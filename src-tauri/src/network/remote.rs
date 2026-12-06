//! LAN phone remote with explicit device pairing.
//!
//! A QR code starts a pairing request. The desktop approves the request, which
//! issues a persistent device token. Approved tokens are stored in the library
//! database and can be revoked individually.

use std::collections::hash_map::RandomState;
use std::fs;
use std::hash::{BuildHasher, Hasher};
use std::io::{Read, Write};
use std::net::{IpAddr, TcpListener, TcpStream, UdpSocket};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::Serialize;
use serde_json::{Value, json};
use tauri::{AppHandle, Emitter};

use crate::audio::state::SharedAudioState;
use crate::library::LibraryDb;

const DEFAULT_PORT: u16 = 38402;
const REMOTE_PAGE: &str = include_str!("remote_page.html");
const PAIR_PAGE: &str = include_str!("pair_page.html");
const PAIR_CODE_TTL: Duration = Duration::from_secs(10 * 60);
const PAIR_REQUEST_TTL: Duration = Duration::from_secs(2 * 60);

#[derive(Clone, Debug, Serialize)]
pub struct PhoneRemoteDeviceInfo {
    pub id: String,
    pub name: String,
    pub created_at: String,
    pub last_seen_at: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct PhoneRemoteRequestInfo {
    pub id: String,
    pub name: String,
    pub created_at: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct PhoneRemoteStatus {
    pub enabled: bool,
    pub port: u16,
    pub url: String,
    pub pairing_url: String,
    pub qr_svg: String,
    pub message: String,
    pub pending_requests: Vec<PhoneRemoteRequestInfo>,
    pub devices: Vec<PhoneRemoteDeviceInfo>,
}

struct Device {
    id: String,
    name: String,
    token: String,
    created_at: String,
    last_seen_at: String,
}

struct PairRequest {
    id: String,
    name: String,
    created: Instant,
    created_at: String,
    approved: bool,
    denied: bool,
    token: Option<String>,
}

struct Inner {
    enabled: bool,
    port: u16,
    url: String,
    pairing_url: String,
    qr_svg: String,
    pair_code: String,
    pair_code_created: Instant,
    message: String,
    stop: Option<Arc<AtomicBool>>,
    app_handle: Option<AppHandle>,
    devices: Vec<Device>,
    requests: Vec<PairRequest>,
}

impl Inner {
    fn cleanup(&mut self) {
        self.requests.retain(|request| {
            request.created.elapsed() < PAIR_REQUEST_TTL
        });
    }

    fn device_for_token(&self, token: &str) -> Option<&Device> {
        self.devices.iter().find(|device| device.token == token)
    }

    fn pair_code_valid(&self, code: &str) -> bool {
        !self.pair_code.is_empty()
            && code == self.pair_code
            && self.pair_code_created.elapsed() < PAIR_CODE_TTL
    }

    fn request(&self, id: &str) -> Option<&PairRequest> {
        self.requests.iter().find(|request| request.id == id)
    }
}

pub struct PhoneRemoteService {
    shared_state: SharedAudioState,
    db: LibraryDb,
    inner: Arc<Mutex<Inner>>,
}

impl PhoneRemoteService {
    pub fn new(shared_state: SharedAudioState, db: LibraryDb) -> Self {
        Self {
            shared_state,
            db,
            inner: Arc::new(Mutex::new(Inner {
                enabled: false,
                port: 0,
                url: String::new(),
                pairing_url: String::new(),
                qr_svg: String::new(),
                pair_code: String::new(),
                pair_code_created: Instant::now(),
                message: "Phone Remote is disabled.".to_string(),
                stop: None,
                app_handle: None,
                devices: Vec::new(),
                requests: Vec::new(),
            })),
        }
    }

    pub fn status(&self) -> PhoneRemoteStatus {
        let mut inner = self.inner.lock().unwrap();
        inner.cleanup();
        refresh_pair_code(&mut inner);
        status_from_inner(&inner)
    }

    pub fn start(&self, app_handle: AppHandle, port: Option<u16>) -> PhoneRemoteStatus {
        let mut inner = self.inner.lock().unwrap();
        if inner.enabled {
            return status_from_inner(&inner);
        }

        let requested_port = port.unwrap_or(DEFAULT_PORT);
        let listener = match TcpListener::bind(("0.0.0.0", requested_port)) {
            Ok(listener) => listener,
            Err(_) => match TcpListener::bind(("0.0.0.0", 0)) {
                Ok(listener) => listener,
                Err(error) => {
                    inner.message = format!("Could not start the phone remote: {error}");
                    return status_from_inner(&inner);
                }
            },
        };
        let Ok(address) = listener.local_addr() else {
            inner.message = "Could not read the phone remote address.".to_string();
            return status_from_inner(&inner);
        };
        let _ = listener.set_nonblocking(true);

        let devices = self
            .db
            .phone_remote_devices()
            .map(|devices| {
                devices
                    .into_iter()
                    .map(|device| Device {
                        id: device.id,
                        name: device.name,
                        token: device.token,
                        created_at: device.created_at,
                        last_seen_at: device.last_seen_at,
                    })
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        let pair_code = session_token();
        let ip = lan_ipv4().unwrap_or(IpAddr::V4(std::net::Ipv4Addr::LOCALHOST));
        let url = format!("http://{ip}:{}", address.port());
        let pairing_url = format!("{url}/pair?code={pair_code}");
        let qr_svg = qr_svg(&pairing_url).unwrap_or_default();
        let stop = Arc::new(AtomicBool::new(false));

        inner.enabled = true;
        inner.port = address.port();
        inner.url = url.clone();
        inner.pairing_url = pairing_url;
        inner.qr_svg = qr_svg;
        inner.pair_code = pair_code;
        inner.pair_code_created = Instant::now();
        inner.message = if ip.is_loopback() {
            "No LAN address found. Connect this computer and the phone to the same network.".to_string()
        } else {
            "Scan the QR code to pair a phone.".to_string()
        };
        inner.stop = Some(stop.clone());
        inner.app_handle = Some(app_handle);
        inner.devices = devices;
        inner.requests.clear();

        let shared_state = self.shared_state.clone();
        let db = self.db.clone();
        let worker_inner = self.inner.clone();
        thread::spawn(move || {
            while !stop.load(Ordering::Acquire) {
                match listener.accept() {
                    Ok((stream, _peer)) => {
                        let inner = worker_inner.clone();
                        let state = shared_state.clone();
                        let db = db.clone();
                        thread::spawn(move || {
                            let _ = handle_request(stream, &inner, &state, &db);
                        });
                    }
                    Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(40));
                    }
                    Err(_) => thread::sleep(Duration::from_millis(100)),
                }
            }
        });

        status_from_inner(&inner)
    }

    pub fn stop(&self) -> PhoneRemoteStatus {
        let mut inner = self.inner.lock().unwrap();
        if let Some(stop) = inner.stop.take() {
            stop.store(true, Ordering::Release);
        }
        inner.enabled = false;
        inner.port = 0;
        inner.url.clear();
        inner.pairing_url.clear();
        inner.qr_svg.clear();
        inner.pair_code.clear();
        inner.message = "Phone Remote is disabled.".to_string();
        inner.app_handle = None;
        inner.requests.clear();
        status_from_inner(&inner)
    }

    pub fn approve(&self, request_id: &str) -> PhoneRemoteStatus {
        let mut inner = self.inner.lock().unwrap();
        inner.cleanup();
        let Some(request) = inner.requests.iter_mut().find(|request| request.id == request_id) else {
            inner.message = "Pairing request expired.".to_string();
            return status_from_inner(&inner);
        };
        if request.approved || request.denied {
            return status_from_inner(&inner);
        }
        let device_id = session_token();
        let token = session_token();
        let now = chrono::Utc::now().to_rfc3339();
        let name = request.name.clone();
        if self
            .db
            .add_phone_remote_device(&device_id, &name, &token)
            .is_ok()
        {
            request.approved = true;
            request.token = Some(token.clone());
            inner.devices.push(Device {
                id: device_id,
                name,
                token,
                created_at: now.clone(),
                last_seen_at: now,
            });
            inner.message = "Phone paired.".to_string();
        } else {
            inner.message = "Could not save the paired phone.".to_string();
        }
        status_from_inner(&inner)
    }

    pub fn deny(&self, request_id: &str) -> PhoneRemoteStatus {
        let mut inner = self.inner.lock().unwrap();
        if let Some(request) = inner.requests.iter_mut().find(|request| request.id == request_id) {
            request.denied = true;
            inner.message = "Pairing request denied.".to_string();
        }
        status_from_inner(&inner)
    }

    pub fn revoke(&self, device_id: &str) -> PhoneRemoteStatus {
        let mut inner = self.inner.lock().unwrap();
        let _ = self.db.remove_phone_remote_device(device_id);
        inner.devices.retain(|device| device.id != device_id);
        inner.message = "Phone removed.".to_string();
        status_from_inner(&inner)
    }
}

fn refresh_pair_code(inner: &mut Inner) {
    if !inner.enabled || inner.url.is_empty() {
        return;
    }
    if !inner.pair_code.is_empty() && inner.pair_code_created.elapsed() < PAIR_CODE_TTL {
        return;
    }
    let code = session_token();
    inner.pair_code = code.clone();
    inner.pair_code_created = Instant::now();
    inner.pairing_url = format!("{}/pair?code={code}", inner.url);
    inner.qr_svg = qr_svg(&inner.pairing_url).unwrap_or_default();
}

fn status_from_inner(inner: &Inner) -> PhoneRemoteStatus {
    PhoneRemoteStatus {
        enabled: inner.enabled,
        port: inner.port,
        url: inner.url.clone(),
        pairing_url: inner.pairing_url.clone(),
        qr_svg: inner.qr_svg.clone(),
        message: inner.message.clone(),
        pending_requests: inner
            .requests
            .iter()
            .filter(|request| !request.approved && !request.denied)
            .map(|request| PhoneRemoteRequestInfo {
                id: request.id.clone(),
                name: request.name.clone(),
                created_at: request.created_at.clone(),
            })
            .collect(),
        devices: inner
            .devices
            .iter()
            .map(|device| PhoneRemoteDeviceInfo {
                id: device.id.clone(),
                name: device.name.clone(),
                created_at: device.created_at.clone(),
                last_seen_at: device.last_seen_at.clone(),
            })
            .collect(),
    }
}

fn session_token() -> String {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let mut first = RandomState::new().build_hasher();
    first.write_u128(now);
    first.write_u32(std::process::id());
    let mut second = RandomState::new().build_hasher();
    second.write_u128(now.rotate_left(37));
    second.write_u32(std::process::id().rotate_left(11));
    format!("{:016x}{:016x}", first.finish(), second.finish())
}

fn lan_ipv4() -> Option<IpAddr> {
    let socket = UdpSocket::bind(("0.0.0.0", 0)).ok()?;
    socket.connect(("8.8.8.8", 80)).ok()?;
    Some(socket.local_addr().ok()?.ip())
}

fn qr_svg(value: &str) -> Option<String> {
    let code = qrcode::QrCode::new(value.as_bytes()).ok()?;
    Some(
        code.render::<qrcode::render::svg::Color>()
            .min_dimensions(220, 220)
            .dark_color(qrcode::render::svg::Color("#061018"))
            .light_color(qrcode::render::svg::Color("#e8f7ff"))
            .build(),
    )
}

fn request_token(path: &str) -> Option<&str> {
    let (_, query) = path.split_once('?')?;
    query.split('&').find_map(|part| {
        let (key, value) = part.split_once('=')?;
        (key == "token").then_some(value)
    })
}

fn request_query_value<'a>(path: &'a str, key: &str) -> Option<&'a str> {
    let (_, query) = path.split_once('?')?;
    query.split('&').find_map(|part| {
        let (part_key, value) = part.split_once('=')?;
        (part_key == key).then_some(value)
    })
}

fn authorized(inner: &Inner, token: &str) -> bool {
    inner.device_for_token(token).is_some()
}

fn read_request(stream: &mut TcpStream) -> std::io::Result<(String, String, String, Vec<u8>)> {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
    let mut buffer = Vec::new();
    let mut temp = [0u8; 4096];
    loop {
        let read = stream.read(&mut temp)?;
        if read == 0 {
            break;
        }
        buffer.extend_from_slice(&temp[..read]);
        if buffer.windows(4).any(|window| window == b"\r\n\r\n") || buffer.len() > 64 * 1024 {
            break;
        }
    }
    let header_end = buffer
        .windows(4)
        .position(|window| window == b"\r\n\r\n")
        .map(|index| index + 4)
        .unwrap_or(buffer.len());
    let headers = String::from_utf8_lossy(&buffer[..header_end]).to_string();
    let request_line = headers.lines().next().unwrap_or_default();
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or_default().to_string();
    let path = parts.next().unwrap_or_default().to_string();

    let content_length = headers
        .lines()
        .find_map(|line| {
            let (key, value) = line.split_once(':')?;
            key.eq_ignore_ascii_case("content-length")
                .then(|| value.trim().parse::<usize>().ok())
                .flatten()
        })
        .unwrap_or(0)
        .min(16 * 1024);
    let body_start = header_end.min(buffer.len());
    while buffer.len() < body_start + content_length {
        let read = stream.read(&mut temp)?;
        if read == 0 {
            break;
        }
        buffer.extend_from_slice(&temp[..read]);
    }
    let body = buffer[body_start..buffer.len().min(body_start + content_length)].to_vec();
    Ok((method, path, headers, body))
}

fn handle_request(
    mut stream: TcpStream,
    inner: &Arc<Mutex<Inner>>,
    shared_state: &SharedAudioState,
    db: &LibraryDb,
) -> std::io::Result<()> {
    let _ = stream.set_write_timeout(Some(Duration::from_secs(2)));
    let (method, path, _headers, body) = read_request(&mut stream)?;

    if method == "GET" && path.starts_with("/pair") {
        let code = request_query_value(&path, "code").unwrap_or_default();
        let valid = inner.lock().unwrap().pair_code_valid(code);
        return if valid {
            write_response(&mut stream, 200, "text/html; charset=utf-8", PAIR_PAGE)
        } else {
            write_response(&mut stream, 403, "text/plain", "Pairing link expired.")
        };
    }

    if method == "POST" && path.starts_with("/api/pair/request") {
        let payload: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
        let code = payload["code"].as_str().unwrap_or_default();
        let name = payload["name"].as_str().unwrap_or("Phone browser").trim();
        let name = if name.is_empty() { "Phone browser" } else { name };
        let mut inner = inner.lock().unwrap();
        inner.cleanup();
        if !inner.pair_code_valid(code) {
            return write_response(&mut stream, 403, "application/json", "{\"error\":\"expired\"}");
        }
        let id = session_token();
        let created_at = chrono::Utc::now().to_rfc3339();
        inner.requests.retain(|request| {
            request.name != name || request.approved || request.denied
        });
        inner.requests.push(PairRequest {
            id: id.clone(),
            name: name.to_string(),
            created: Instant::now(),
            created_at,
            approved: false,
            denied: false,
            token: None,
        });
        let body = json!({ "id": id }).to_string();
        return write_response(&mut stream, 200, "application/json", &body);
    }

    if method == "GET" && path.starts_with("/api/pair/status") {
        let id = request_query_value(&path, "id").unwrap_or_default();
        let mut inner = inner.lock().unwrap();
        inner.cleanup();
        let Some(request) = inner.request(id) else {
            return write_response(&mut stream, 403, "application/json", "{\"status\":\"expired\"}");
        };
        let (status, token) = if request.approved {
            ("approved", request.token.clone())
        } else if request.denied {
            ("denied", None)
        } else {
            ("pending", None)
        };
        let body = json!({ "status": status, "token": token }).to_string();
        return write_response(&mut stream, 200, "application/json", &body);
    }

    let token = request_token(&path).unwrap_or_default();
    {
        let inner = inner.lock().unwrap();
        if !authorized(&inner, token) {
            return write_response(&mut stream, 403, "text/plain", "Forbidden");
        }
    }

    if method == "GET" && (path == "/" || path.starts_with("/?")) {
        return write_response(&mut stream, 200, "text/html; charset=utf-8", REMOTE_PAGE);
    }

    if method == "GET" && path.starts_with("/api/state") {
        let state = shared_state.get_state();
        let body = serde_json::to_string(&json!({
            "playing": state.playing,
            "position": state.position_sec,
            "duration": state.duration_sec,
            "volume": state.volume,
            "title": state.track_title,
            "artist": state.track_artist,
            "album": state.track_album,
            "track_path": state.track_path,
            "has_track": state.track_path.is_some(),
        }))
        .unwrap_or_else(|_| "{}".to_string());
        return write_response(&mut stream, 200, "application/json", &body);
    }

    if method == "GET" && path.starts_with("/api/art") {
        let state = shared_state.get_state();
        let Some(track_path) = state.track_path else {
            return write_response(&mut stream, 404, "text/plain", "No track");
        };
        let art_path = db
            .track(&track_path)
            .ok()
            .flatten()
            .and_then(|track| track.art_path);
        let Some(art_path) = art_path else {
            return write_response(&mut stream, 404, "text/plain", "No artwork");
        };
        let Some(mime) = art_mime(&art_path) else {
            return write_response(&mut stream, 404, "text/plain", "Unsupported artwork");
        };
        let Ok(bytes) = fs::read(&art_path) else {
            return write_response(&mut stream, 404, "text/plain", "No artwork");
        };
        return write_bytes_response(&mut stream, 200, mime, &bytes);
    }

    if method == "POST" && path.starts_with("/api/command") {
        let command: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
        let action = command["action"].as_str().unwrap_or_default();
        if matches!(action, "toggle" | "play" | "pause" | "next" | "previous" | "seek" | "volume") {
            let payload = json!({
                "action": action,
                "value": command.get("value").cloned().unwrap_or(Value::Null),
            });
            if let Some(app) = inner.lock().unwrap().app_handle.clone() {
                let _ = app.emit("phone-remote:command", payload);
            }
            return write_response(&mut stream, 200, "application/json", "{\"ok\":true}");
        }
        return write_response(&mut stream, 400, "application/json", "{\"ok\":false}");
    }

    write_response(&mut stream, 404, "text/plain", "Not found")
}

fn art_mime(path: &str) -> Option<&'static str> {
    match path.rsplit('.').next()?.to_ascii_lowercase().as_str() {
        "jpg" | "jpeg" => Some("image/jpeg"),
        "png" => Some("image/png"),
        "webp" => Some("image/webp"),
        "gif" => Some("image/gif"),
        "bmp" => Some("image/bmp"),
        "tif" | "tiff" => Some("image/tiff"),
        _ => None,
    }
}

fn write_bytes_response(
    stream: &mut TcpStream,
    status: u16,
    content_type: &str,
    body: &[u8],
) -> std::io::Result<()> {
    let reason = if status == 200 { "OK" } else { "Not Found" };
    let header = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
        body.len()
    );
    stream.write_all(header.as_bytes())?;
    stream.write_all(body)
}

fn write_response(stream: &mut TcpStream, status: u16, content_type: &str, body: &str) -> std::io::Result<()> {
    let reason = match status {
        200 => "OK",
        400 => "Bad Request",
        403 => "Forbidden",
        _ => "Not Found",
    };
    let response = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n{body}",
        body.as_bytes().len()
    );
    stream.write_all(response.as_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn token_is_required_and_long_enough() {
        let token = session_token();
        assert_eq!(token.len(), 32);
        assert!(!token.contains('-'));
        assert_eq!(request_token("/?token=abc"), Some("abc"));
        assert_eq!(request_token("/?x=1&token=def"), Some("def"));
        assert_eq!(request_token("/"), None);
    }

    #[test]
    fn remote_url_renders_a_qr_svg() {
        let svg = qr_svg("http://192.168.1.20:38402/pair?code=example").expect("qr");
        assert!(svg.contains("<svg"));
        assert!(svg.contains("</svg>"));
    }
}
