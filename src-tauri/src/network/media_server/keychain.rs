use anyhow::{Context, Result};

const SERVICE: &str = "com.tastra.media-server";

fn entry(server_id: i64) -> Result<keyring::Entry> {
    keyring::Entry::new(SERVICE, &format!("server-{server_id}"))
        .context("The operating system keychain is not available.")
}

pub fn store(server_id: i64, secret: &str) -> Result<()> {
    entry(server_id)?
        .set_password(secret)
        .context("Could not save the media server credential in the system keychain.")
}

pub fn load(server_id: i64) -> Result<String> {
    entry(server_id)?
        .get_password()
        .context("Could not read the media server credential from the system keychain.")
}

pub fn delete(server_id: i64) {
    if let Ok(entry) = entry(server_id) {
        let _ = entry.delete_credential();
    }
}
