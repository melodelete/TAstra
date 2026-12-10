import { useEffect, useRef, useState } from "react";

interface GreetingCopy {
  id: string;
  primary: string;
  subline: string;
}

interface BucketPalette {
  top: [number, number, number];
  mid: [number, number, number];
  bottom: [number, number, number];
  starOpacity: number;
}

interface PixelStar {
  gx: number;
  gy: number;
  phase: number;
  freq: number;
  bright: number;
  cross: boolean;
}

interface PixelCluster {
  gx: number;
  gy: number;
}

interface StarField {
  stars: PixelStar[];
  clusters: PixelCluster[];
}

interface SkyColorKeyframe {
  hour: number;
  top: [number, number, number];
  mid: [number, number, number];
  bottom: [number, number, number];
  stars: number;
}

type TimeBucket = "morning" | "afternoon" | "evening" | "late-night";

const SKY_PIXEL_SCALE = 4;
const STAR_GRID_SIZE = 6;
const STAR_PIXEL_SIZE = 2;
const STAR_CLUSTER_RATIO = 0.16;
const STAR_OPACITY_SCALE = 0.52;
const GREETING_ROTATION_MS = 30 * 60 * 1000;

const SKY_COLOR_KEYFRAMES: SkyColorKeyframe[] = [
  {
    hour: 0,
    top: [10, 13, 28],
    mid: [7, 8, 15],
    bottom: [4, 4, 10],
    stars: 1.0,
  },
  {
    hour: 4,
    top: [12, 16, 36],
    mid: [8, 10, 16],
    bottom: [4, 4, 10],
    stars: 0.9,
  },
  {
    hour: 4.6,
    top: [18, 16, 52],
    mid: [11, 10, 20],
    bottom: [5, 4, 10],
    stars: 0.78,
  },
  {
    hour: 5,
    top: [30, 18, 64],
    mid: [16, 12, 28],
    bottom: [6, 5, 12],
    stars: 0.65,
  },
  {
    hour: 5.35,
    top: [58, 24, 68],
    mid: [22, 13, 30],
    bottom: [6, 5, 12],
    stars: 0.5,
  },
  {
    hour: 5.8,
    top: [90, 32, 64],
    mid: [30, 14, 24],
    bottom: [7, 5, 12],
    stars: 0.25,
  },
  {
    hour: 6.15,
    top: [116, 52, 64],
    mid: [35, 18, 20],
    bottom: [7, 5, 11],
    stars: 0.14,
  },
  {
    hour: 6.5,
    top: [138, 72, 64],
    mid: [42, 20, 16],
    bottom: [8, 6, 10],
    stars: 0.05,
  },
  {
    hour: 6.9,
    top: [142, 104, 88],
    mid: [40, 28, 20],
    bottom: [8, 7, 10],
    stars: 0.02,
  },
  {
    hour: 7.3,
    top: [130, 136, 152],
    mid: [34, 44, 54],
    bottom: [8, 10, 12],
    stars: 0.0,
  },
  {
    hour: 7.8,
    top: [114, 146, 170],
    mid: [28, 38, 50],
    bottom: [7, 10, 12],
    stars: 0.0,
  },
  {
    hour: 9,
    top: [90, 138, 170],
    mid: [24, 36, 48],
    bottom: [7, 10, 12],
    stars: 0.0,
  },
  {
    hour: 12,
    top: [74, 120, 152],
    mid: [20, 32, 48],
    bottom: [6, 9, 12],
    stars: 0.0,
  },
  {
    hour: 15,
    top: [80, 112, 144],
    mid: [22, 30, 42],
    bottom: [6, 8, 9],
    stars: 0.0,
  },
  {
    hour: 17,
    top: [144, 96, 80],
    mid: [40, 26, 20],
    bottom: [8, 6, 10],
    stars: 0.0,
  },
  {
    hour: 18,
    top: [144, 64, 64],
    mid: [42, 16, 16],
    bottom: [9, 5, 10],
    stars: 0.05,
  },
  {
    hour: 19,
    top: [96, 32, 80],
    mid: [26, 12, 24],
    bottom: [7, 5, 12],
    stars: 0.2,
  },
  {
    hour: 20,
    top: [36, 24, 56],
    mid: [14, 12, 28],
    bottom: [6, 5, 14],
    stars: 0.5,
  },
  {
    hour: 22,
    top: [16, 20, 40],
    mid: [9, 10, 20],
    bottom: [4, 4, 12],
    stars: 0.85,
  },
  {
    hour: 24,
    top: [10, 13, 28],
    mid: [7, 8, 15],
    bottom: [4, 4, 10],
    stars: 1.0,
  },
];

const PLAYFUL_GREETINGS: GreetingCopy[] = [
  {
    id: "playful-back-again",
    primary: "Back again.",
    subline: "Your music, my liege.",
  },
  { id: "playful-silence", primary: "Silence?", subline: "Not today." },
  {
    id: "playful-missed-you",
    primary: "Missed you!",
    subline: "Don't look behind you",
  },
  { id: "playful-no-algo", primary: "No algorithm.", subline: "Just you." },
  { id: "playful-aux", primary: "The aux is yours.", subline: "" },
  {
    id: "playful-video",
    primary: "Now a video player!",
    subline: "Just kidding",
  },
  {
    id: "playful-japanese",
    primary: "何か日本語で",
    subline: "It's something in Japanese",
  },
  {
    id: "playful-quote",
    primary: "To know your enemy is to listen to their bad music",
    subline: "- Sun Tzu, The Art of War ...maybe (idk tho)",
  },
  {
    id: "playful-test",
    primary: "test1_funny_dialogue",
    subline: "i ran out of ideas please laugh",
  },
  {
    id: "playful-hey",
    primary: "hey...",
    subline: "does anyone even read these?",
  },
  { id: "playful-ranked", primary: "New feature:", subline: "TAstra ranked" },
  {
    id: "playful-mistake",
    primary: "Here is the AUX",
    subline: "DO NOT MESS THIS UP",
  },
  {
    id: "playful-claude",
    primary: "Claude Flibbergibbeted this",
    subline: "If anything's broken, blame Claude",
  },
  {
    id: "playful-cable",
    primary: "Now featuring interdimensional cable",
    subline: "This plumbus thing is really cool",
  },
  { id: "playful-train", primary: "I like trains", subline: "" },
  {
    id: "playful-chips",
    primary: "You call these things chips?",
    subline:
      "Instead of Crispity Cruncy Munchie Crackerjack Snacker Nibbler Snap Crack N Pop Westpoolchestershireshire Queen's Lovely Jubily Delight?",
  },
  {
    id: "playful-yikes",
    primary: "hey...",
    subline: "I just saw your play history... yikes...",
  },
  {
    id: "playful-combust",
    primary: "feeling cute",
    subline: "might spontaniously combust later",
  },
  {
    id: "playful-hunger",
    primary: "Feeling hungry...",
    subline: "Got any spare RAM?",
  },
  {
    id: "playful-break",
    primary: "Let me break it down for you...",
    subline: "*breakdances*",
  },
  {
    id: "playful-sad",
    primary: '"Not everything has to be funny"',
    subline: "- The guy next to me when writing these",
  },
  { id: "playful-silenceno", primary: "Silence?", subline: "nuh uh" },
  {
    id: "playful-helldivers",
    primary: "All for Super Earth!",
    subline: "...and a good cup of libertea",
  },
];

const TIME_AWARE_GREETINGS: Array<{
  startMinute: number;
  endMinute: number;
  messages: GreetingCopy[];
}> = [
  {
    startMinute: 0,
    endMinute: 180,
    messages: [
      { id: "late-still-up", primary: "Still up?", subline: "Go to sleep." },
      { id: "late-same", primary: "Late night?", subline: "Same." },
    ],
  },
  {
    startMinute: 180,
    endMinute: 300,
    messages: [
      { id: "late-same", primary: "Late night?", subline: "Same." },
      {
        id: "late-void",
        primary: "3 AM again, huh",
        subline: "The void has music in it",
      },
      { id: "late-still-up", primary: "Still up?", subline: "Go to sleep." },
      {
        id: "late-walls",
        primary: "3 AM...",
        subline: "THEY ARE IN YOUR WALLS",
      },
      {
        id: "late-british",
        primary: "You still awake?",
        subline: "That's a bit cringe innit bruv?",
      },
    ],
  },
  {
    startMinute: 300,
    endMinute: 420,
    messages: [
      { id: "morning-easy", primary: "Morning.", subline: "It's too early." },
    ],
  },
  {
    startMinute: 420,
    endMinute: 660,
    messages: [
      {
        id: "morning-good",
        primary: "Good morning!",
        subline: "Conquer the day",
      },
      {
        id: "morning-easytwo",
        primary: "Morning.",
        subline: "Time to break your eardrums.",
      },
    ],
  },
  {
    startMinute: 660,
    endMinute: 720,
    messages: [
      {
        id: "late-morning",
        primary: "Late morning.",
        subline: "Have you gotten your coffee yet?",
      },
    ],
  },
  {
    startMinute: 720,
    endMinute: 840,
    messages: [
      {
        id: "afternoon-halfway",
        primary: "Good afternoon.",
        subline: "Halfway there.",
      },
    ],
  },
  {
    startMinute: 840,
    endMinute: 1020,
    messages: [
      {
        id: "afternoon-stretch",
        primary: "Afternoon stretch.",
        subline: "One more push.",
      },
    ],
  },
  {
    startMinute: 1020,
    endMinute: 1080,
    messages: [
      {
        id: "sunset-switch",
        primary: "Sunset switch.",
        subline: "Set the evening tone.",
      },
    ],
  },
  {
    startMinute: 1080,
    endMinute: 1380,
    messages: [
      {
        id: "evening-night",
        primary: "Good evening.",
        subline: "The night is yours.",
      },
    ],
  },
  {
    startMinute: 1380,
    endMinute: 1440,
    messages: [
      { id: "late-same", primary: "Late night?", subline: "Same." },
      {
        id: "late-still-up",
        primary: "Still up?",
        subline: "TAstra never sleeps either.",
      },
    ],
  },
];

function getTimeBucket(date: Date): TimeBucket {
  const hour = date.getHours();
  if (hour >= 5 && hour <= 11) return "morning";
  if (hour >= 12 && hour <= 17) return "afternoon";
  if (hour >= 18 && hour <= 22) return "evening";
  return "late-night";
}

function getMinutesOfDay(date: Date): number {
  return date.getHours() * 60 + date.getMinutes();
}

function getDayAwareGreetings(date: Date): GreetingCopy[] {
  const messages: GreetingCopy[] = [];
  const day = date.getDay();
  if (day === 1) {
    messages.push({
      id: "day-monday",
      primary: "Monday.",
      subline: "Let's fix that.",
    });
  }
  if (day === 3) {
    messages.push({
      id: "day-wednesday",
      primary: "It's Wednesday somehow.",
      subline: "",
    });
  }
  if (day === 5) {
    messages.push({
      id: "day-friday",
      primary: "It's Friday.",
      subline: "You made it.",
    });
  }
  if (day === 0) {
    messages.push({
      id: "day-sunday",
      primary: "Sunday already?",
      subline: "Put something good on.",
    });
  }
  return messages;
}

function getTimeAwareGreetings(date: Date): GreetingCopy[] {
  const minuteOfDay = getMinutesOfDay(date);
  const window = TIME_AWARE_GREETINGS.find(
    (entry) =>
      minuteOfDay >= entry.startMinute && minuteOfDay < entry.endMinute,
  );
  return window?.messages ?? [];
}

function getMinuteStamp(date: Date): number {
  return Math.floor(date.getTime() / 60000);
}

function pickRandomGreeting(
  messages: GreetingCopy[],
  previousId: string | null,
): GreetingCopy {
  if (messages.length === 0) return PLAYFUL_GREETINGS[0];
  if (messages.length === 1) return messages[0];

  const filtered = previousId
    ? messages.filter((message) => message.id !== previousId)
    : messages;
  const candidates = filtered.length > 0 ? filtered : messages;
  const index = Math.floor(Math.random() * candidates.length);
  return candidates[index];
}

interface WeightedGreetingPool {
  messages: GreetingCopy[];
  weight: number;
}

const GREETING_WEIGHT_TIME_AWARE = 0.4;
const GREETING_WEIGHT_DAY_AWARE = 0.28;
const GREETING_WEIGHT_PLAYFUL = 0.32;

function pickWeightedGreetingPool(
  pools: WeightedGreetingPool[],
): WeightedGreetingPool {
  if (pools.length === 1) return pools[0];
  const totalWeight = pools.reduce((sum, pool) => sum + pool.weight, 0);
  if (totalWeight <= 0) return pools[0];

  let threshold = Math.random() * totalWeight;
  for (const pool of pools) {
    threshold -= pool.weight;
    if (threshold <= 0) return pool;
  }
  return pools[pools.length - 1];
}

function chooseGreeting(
  previousId: string | null,
  now: Date,
): GreetingCopy & { bucket: TimeBucket } {
  const bucket = getTimeBucket(now);
  const timeAware = getTimeAwareGreetings(now);
  const dayAware = getDayAwareGreetings(now);
  const playful = [...PLAYFUL_GREETINGS];

  const pools: WeightedGreetingPool[] = [];
  if (timeAware.length > 0) {
    pools.push({ messages: timeAware, weight: GREETING_WEIGHT_TIME_AWARE });
  }
  if (dayAware.length > 0) {
    pools.push({ messages: dayAware, weight: GREETING_WEIGHT_DAY_AWARE });
  }
  if (playful.length > 0) {
    pools.push({ messages: playful, weight: GREETING_WEIGHT_PLAYFUL });
  }

  const fallbackMessages =
    timeAware.length > 0 ? timeAware : dayAware.length > 0 ? dayAware : playful;
  if (pools.length === 0) {
    pools.push({ messages: fallbackMessages, weight: 1 });
  }

  const selectedPool = pickWeightedGreetingPool(pools);
  let greeting = pickRandomGreeting(selectedPool.messages, previousId);
  if (previousId && greeting.id === previousId) {
    const alternatives = pools
      .flatMap((pool) => pool.messages)
      .filter((candidate) => candidate.id !== previousId);
    if (alternatives.length > 0) {
      greeting = pickRandomGreeting(alternatives, previousId);
    }
  }

  return { ...greeting, bucket };
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothStep(t: number): number {
  return t * t * (3 - 2 * t);
}

function lerpColor(
  a: [number, number, number],
  b: [number, number, number],
  t: number,
): [number, number, number] {
  return [
    Math.round(lerp(a[0], b[0], t)),
    Math.round(lerp(a[1], b[1], t)),
    Math.round(lerp(a[2], b[2], t)),
  ];
}

function getAdaptivePalette(date: Date): BucketPalette {
  const hour = date.getHours() + date.getMinutes() / 60;

  for (let i = 0; i < SKY_COLOR_KEYFRAMES.length - 1; i++) {
    const current = SKY_COLOR_KEYFRAMES[i];
    const next = SKY_COLOR_KEYFRAMES[i + 1];

    if (hour < current.hour || hour > next.hour) continue;

    const segmentLength = next.hour - current.hour;
    const rawT = segmentLength <= 0 ? 0 : (hour - current.hour) / segmentLength;
    const t = smoothStep(Math.max(0, Math.min(rawT, 1)));

    return {
      top: lerpColor(current.top, next.top, t),
      mid: lerpColor(current.mid, next.mid, t),
      bottom: lerpColor(current.bottom, next.bottom, t),
      starOpacity: lerp(current.stars, next.stars, t) * STAR_OPACITY_SCALE,
    };
  }

  const fallback = SKY_COLOR_KEYFRAMES[0];
  return {
    top: fallback.top,
    mid: fallback.mid,
    bottom: fallback.bottom,
    starOpacity: fallback.stars * STAR_OPACITY_SCALE,
  };
}

function drawPixelSky(
  canvas: HTMLCanvasElement,
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
  palette: BucketPalette,
): void {
  const lowWidth = Math.max(1, Math.ceil(width / SKY_PIXEL_SCALE));
  const lowHeight = Math.max(1, Math.ceil(height / SKY_PIXEL_SCALE));

  if (canvas.width !== lowWidth || canvas.height !== lowHeight) {
    canvas.width = lowWidth;
    canvas.height = lowHeight;
  }

  const imageData = context.createImageData(lowWidth, lowHeight);
  const data = imageData.data;

  for (let y = 0; y < lowHeight; y++) {
    const t = lowHeight <= 1 ? 0 : y / (lowHeight - 1);
    const tCurved = Math.pow(t, 0.7);

    let rgb: [number, number, number];
    if (tCurved < 0.3) {
      rgb = lerpColor(palette.top, palette.mid, tCurved / 0.3);
    } else {
      const bottomBlend = Math.pow((tCurved - 0.3) / 0.7, 1.6);
      rgb = lerpColor(palette.mid, palette.bottom, Math.min(bottomBlend, 1));
    }

    for (let x = 0; x < lowWidth; x++) {
      const index = (y * lowWidth + x) * 4;
      const dither = (x * 17 + y * 29) % 13 === 0 ? 2 : 0;
      data[index] = Math.min(255, rgb[0] + dither);
      data[index + 1] = Math.min(255, rgb[1] + dither);
      data[index + 2] = Math.min(255, rgb[2] + dither);
      data[index + 3] = 255;
    }
  }

  context.putImageData(imageData, 0, 0);
  context.imageSmoothingEnabled = false;
}

function createStarField(width: number, height: number): StarField {
  const columns = Math.max(1, Math.ceil(width / STAR_GRID_SIZE));
  const rows = Math.max(1, Math.ceil((height * 0.8) / STAR_GRID_SIZE));
  const starCount = Math.max(
    24,
    Math.min(120, Math.round(columns * rows * 0.035)),
  );
  const clusterCount = Math.max(
    6,
    Math.min(24, Math.round(starCount * STAR_CLUSTER_RATIO)),
  );

  const stars: PixelStar[] = Array.from({ length: starCount }, () => ({
    gx: Math.floor(Math.random() * columns),
    gy: Math.floor(Math.random() * rows),
    phase: Math.random() * Math.PI * 2,
    freq: 0.24 + Math.random() * 0.48,
    bright: 0.48 + Math.random() * 0.52,
    cross: Math.random() > 0.82,
  }));

  const clusters: PixelCluster[] = Array.from({ length: clusterCount }, () => ({
    gx: Math.floor(Math.random() * columns),
    gy: Math.floor(Math.random() * rows),
  }));

  return { stars, clusters };
}

function drawStarField(
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
  starField: StarField,
  opacity: number,
  timestamp: number,
): void {
  context.clearRect(0, 0, width, height);
  if (opacity <= 0.01) return;

  for (const cluster of starField.clusters) {
    const clusterOpacity = opacity * 0.065;
    context.fillStyle = `rgba(200, 210, 232, ${clusterOpacity})`;
    for (let dx = 0; dx < 3; dx++) {
      for (let dy = 0; dy < 2; dy++) {
        context.fillRect(
          (cluster.gx + dx) * STAR_GRID_SIZE,
          (cluster.gy + dy) * STAR_GRID_SIZE,
          STAR_PIXEL_SIZE,
          STAR_PIXEL_SIZE,
        );
      }
    }
  }

  const now = timestamp / 1000;
  for (const star of starField.stars) {
    const raw = 0.5 + 0.5 * Math.sin(now * star.freq + star.phase);
    const level = Math.floor(raw * 4) / 4;
    const alpha = opacity * star.bright * (0.34 + 0.66 * level);

    const x = star.gx * STAR_GRID_SIZE;
    const y = star.gy * STAR_GRID_SIZE;

    context.fillStyle = `rgba(222, 230, 244, ${alpha})`;
    context.fillRect(x, y, STAR_PIXEL_SIZE, STAR_PIXEL_SIZE);

    if (star.cross && level > 0.5) {
      const dim = alpha * 0.34;
      context.fillStyle = `rgba(222, 230, 244, ${dim})`;
      context.fillRect(
        x - STAR_PIXEL_SIZE,
        y,
        STAR_PIXEL_SIZE,
        STAR_PIXEL_SIZE,
      );
      context.fillRect(
        x + STAR_PIXEL_SIZE,
        y,
        STAR_PIXEL_SIZE,
        STAR_PIXEL_SIZE,
      );
      context.fillRect(
        x,
        y - STAR_PIXEL_SIZE,
        STAR_PIXEL_SIZE,
        STAR_PIXEL_SIZE,
      );
    }
  }
}

export function HomeGreetingCard({
  totalTracks,
  totalAlbums,
  totalArtists,
  totalDurationSeconds,
  hasLibraryContent,
  mode = "greeting",
  onOpenLibrary,
}: {
  totalTracks: number;
  totalAlbums: number;
  totalArtists: number;
  totalDurationSeconds: number;
  hasLibraryContent: boolean;
  mode?: "greeting" | "clock" | "binary-clock";
  onOpenLibrary?: () => void;
}) {
  const [greeting, setGreeting] = useState(() =>
    chooseGreeting(null, new Date()),
  );
  const [clockNow, setClockNow] = useState(() => new Date());
  const palette = getAdaptivePalette(new Date());

  const cardRef = useRef<HTMLDivElement>(null);
  const skyCanvasRef = useRef<HTMLCanvasElement>(null);
  const starCanvasRef = useRef<HTMLCanvasElement>(null);
  const lastSkyMinuteRef = useRef(-1);
  const isActiveRef = useRef(true);

  // Format duration
  const formatExactDuration = (seconds: number): string => {
    const totalSec = Math.max(0, Math.round(seconds));
    const hours = Math.floor(totalSec / 3600);
    const minutes = Math.floor((totalSec % 3600) / 60);
    const secs = totalSec % 60;
    if (hours > 0) {
      return `${hours}h ${minutes}m ${secs}s`;
    }
    if (minutes > 0) {
      return `${minutes}m ${secs}s`;
    }
    return `${secs}s`;
  };

  const formatHomeClockTime = (date: Date): string => {
    return new Intl.DateTimeFormat(undefined, {
      hour: "numeric",
      minute: "2-digit",
    }).format(date);
  };

  const formatHomeClockDate = (date: Date): string => {
    return new Intl.DateTimeFormat(undefined, {
      weekday: "long",
      month: "long",
      day: "numeric",
    }).format(date);
  };

  // Clock update
  useEffect(() => {
    if (mode !== "clock" && mode !== "binary-clock") return;

    let intervalId: number | null = null;
    const updateClock = () => setClockNow(new Date());
    updateClock();

    const now = new Date();
    const intervalMs = mode === "binary-clock" ? 1000 : 60000;
    const elapsedInInterval =
      mode === "binary-clock"
        ? now.getMilliseconds()
        : now.getSeconds() * 1000 + now.getMilliseconds();
    const timeoutId = window.setTimeout(
      () => {
        updateClock();
        intervalId = window.setInterval(updateClock, intervalMs);
      },
      Math.max(100, intervalMs - elapsedInInterval),
    );

    return () => {
      window.clearTimeout(timeoutId);
      if (intervalId !== null) {
        window.clearInterval(intervalId);
      }
    };
  }, [mode]);

  // Greeting rotation
  useEffect(() => {
    const intervalId = window.setInterval(() => {
      const now = new Date();
      setGreeting((current) => chooseGreeting(current.id, now));
    }, GREETING_ROTATION_MS);
    return () => window.clearInterval(intervalId);
  }, []);

  // Animation loop - optimized: star animation at 30fps, palette sync every minute
  useEffect(() => {
    if (!hasLibraryContent) return;

    const card = cardRef.current;
    const skyCanvas = skyCanvasRef.current;
    const starCanvas = starCanvasRef.current;
    if (!card || !skyCanvas || !starCanvas) return;

    const skyContext = skyCanvas.getContext("2d");
    const starContext = starCanvas.getContext("2d");
    if (!skyContext || !starContext) return;

    let lastWidth = 0;
    let lastHeight = 0;
    let lastPalette: BucketPalette | null = null;
    let animationFrameId: number | null = null;
    let isVisible = true;
    let lastFrameTime = 0;
    let starField: StarField | null = null;
    let paletteSyncInterval: number | null = null;

    // Star animation runs at 30fps - twinkling doesn't need 60fps
    const STAR_ANIMATION_INTERVAL = 1000 / 30; // ~33ms per frame

    const syncCanvasDimensions = () => {
      const nextWidth = Math.max(1, Math.floor(card.clientWidth));
      const nextHeight = Math.max(1, Math.floor(card.clientHeight));
      if (nextWidth === lastWidth && nextHeight === lastHeight) return;

      lastWidth = nextWidth;
      lastHeight = nextHeight;

      starCanvas.width = nextWidth;
      starCanvas.height = nextHeight;

      // Recreate star field when dimensions change
      starField = createStarField(nextWidth, nextHeight);

      const currentPalette = getAdaptivePalette(new Date());
      lastPalette = currentPalette;
      drawPixelSky(
        skyCanvas,
        skyContext,
        nextWidth,
        nextHeight,
        currentPalette,
      );
      card.style.setProperty(
        "--home-greeting-top-color",
        `rgba(${currentPalette.top[0]}, ${currentPalette.top[1]}, ${currentPalette.top[2]}, 0.62)`,
      );
      lastSkyMinuteRef.current = getMinuteStamp(new Date());
    };

    const syncPaletteFromNow = (now: Date) => {
      const currentPalette = getAdaptivePalette(now);
      lastPalette = currentPalette;
      drawPixelSky(
        skyCanvas,
        skyContext,
        lastWidth,
        lastHeight,
        currentPalette,
      );
      card.style.setProperty(
        "--home-greeting-top-color",
        `rgba(${currentPalette.top[0]}, ${currentPalette.top[1]}, ${currentPalette.top[2]}, 0.62)`,
      );
      lastSkyMinuteRef.current = getMinuteStamp(now);
    };

    // Palette sync runs every 30 seconds (more efficient than checking every frame)
    const startPaletteSync = () => {
      if (paletteSyncInterval !== null) return;
      paletteSyncInterval = window.setInterval(() => {
        if (!isVisible) return;
        const now = new Date();
        const currentMinute = getMinuteStamp(now);
        if (currentMinute !== lastSkyMinuteRef.current) {
          syncPaletteFromNow(now);
        }
      }, 30000);
    };

    const stopPaletteSync = () => {
      if (paletteSyncInterval !== null) {
        window.clearInterval(paletteSyncInterval);
        paletteSyncInterval = null;
      }
    };

    const drawFrame = (timestamp: number) => {
      if (!isActiveRef.current || !isVisible) {
        animationFrameId = window.requestAnimationFrame(drawFrame);
        return;
      }

      // Throttle star animation to 30fps - twinkling doesn't need 60fps
      if (timestamp - lastFrameTime >= STAR_ANIMATION_INTERVAL) {
        lastFrameTime = timestamp;
        if (lastPalette && starField) {
          drawStarField(
            starContext,
            lastWidth,
            lastHeight,
            starField,
            lastPalette.starOpacity,
            timestamp,
          );
        }
      }

      animationFrameId = window.requestAnimationFrame(drawFrame);
    };

    const startAnimation = () => {
      if (animationFrameId !== null) return;
      animationFrameId = window.requestAnimationFrame(drawFrame);
    };

    const stopAnimation = () => {
      if (animationFrameId === null) return;
      window.cancelAnimationFrame(animationFrameId);
      animationFrameId = null;
    };

    const handleVisibilityChange = () => {
      if (document.hidden) {
        isVisible = false;
        return;
      }
      isVisible = true;
      lastSkyMinuteRef.current = -1;
      syncCanvasDimensions();
    };

    // Use IntersectionObserver to pause when card is not in viewport
    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          isVisible = entry.isIntersecting;
        });
      },
      { threshold: 0.1 },
    );
    observer.observe(card);

    const resizeObserver = new ResizeObserver(() => syncCanvasDimensions());
    resizeObserver.observe(card);

    // Initialize star field
    syncCanvasDimensions();
    startPaletteSync();
    startAnimation();
    document.addEventListener("visibilitychange", handleVisibilityChange);

    return () => {
      isActiveRef.current = false;
      stopAnimation();
      stopPaletteSync();
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      resizeObserver.disconnect();
      observer.disconnect();
    };
  }, [hasLibraryContent]);

  if (!hasLibraryContent) {
    return (
      <div className="home-view">
        <div className="home-placeholder">
          <div className="home-placeholder-icon">
            <svg
              width="48"
              height="48"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
            >
              <rect x="3" y="3" width="7" height="7" rx="1" />
              <rect x="14" y="3" width="7" height="7" rx="1" />
              <rect x="3" y="14" width="7" height="7" rx="1" />
              <rect x="14" y="14" width="7" height="7" rx="1" />
            </svg>
          </div>
          <h2>Your library is empty</h2>
          <p>
            Add a music folder in Library to populate your dashboard with
            recent listening and rediscovery picks.
          </p>
          {onOpenLibrary && (
            <button
              type="button"
              className="home-placeholder-action"
              onClick={onOpenLibrary}
            >
              Open Library
            </button>
          )}
        </div>
      </div>
    );
  }

  const clockGreeting = {
    primary: formatHomeClockTime(clockNow),
    subline: formatHomeClockDate(clockNow),
  };

  return (
    <section
      ref={cardRef}
      className={`home-greeting-card is-${greeting.bucket}`}
      style={
        {
          "--home-greeting-top-color": `rgba(${palette.top[0]}, ${palette.top[1]}, ${palette.top[2]}, 0.62)`,
        } as React.CSSProperties
      }
    >
      <canvas
        ref={skyCanvasRef}
        className="home-greeting-sky-canvas"
        aria-hidden="true"
      />
      <canvas
        ref={starCanvasRef}
        className="home-greeting-star-canvas"
        aria-hidden="true"
      />
      {mode &&
      mode !== "greeting" &&
      mode !== "clock" &&
      mode !== "binary-clock" ? (
        <div className="home-greeting-content" aria-hidden="true" />
      ) : (
        <div className="home-greeting-content">
          {mode === "binary-clock" ? (
            <BinaryClock
              date={clockNow}
              dateLabel={formatHomeClockDate(clockNow)}
            />
          ) : (
            <>
              <h1 className="home-greeting-message">
                {mode === "clock" ? clockGreeting.primary : greeting.primary}
              </h1>
              {(mode === "clock"
                ? clockGreeting.subline
                : greeting.subline
              ).trim().length > 0 && (
                <p className="home-greeting-subline">
                  {mode === "clock" ? clockGreeting.subline : greeting.subline}
                </p>
              )}
            </>
          )}
        </div>
      )}
      <div className="home-greeting-stats">
        <div className="home-greeting-stat home-greeting-stat-duration">
          <span className="home-greeting-stat-label">Total Time</span>
          <span className="home-greeting-stat-value">
            {formatExactDuration(totalDurationSeconds)}
          </span>
        </div>
        <div className="home-greeting-stat">
          <span className="home-greeting-stat-label">Tracks</span>
          <span className="home-greeting-stat-value">
            {totalTracks.toLocaleString()}
          </span>
        </div>
        <div className="home-greeting-stat">
          <span className="home-greeting-stat-label">Albums</span>
          <span className="home-greeting-stat-value">
            {totalAlbums.toLocaleString()}
          </span>
        </div>
        <div className="home-greeting-stat">
          <span className="home-greeting-stat-label">Artists</span>
          <span className="home-greeting-stat-value">
            {totalArtists.toLocaleString()}
          </span>
        </div>
      </div>
      {!hasLibraryContent && onOpenLibrary && (
        <button
          className="settings-btn settings-btn-primary home-greeting-library-link"
          onClick={onOpenLibrary}
        >
          Open Library
        </button>
      )}
    </section>
  );
}

// BCD Binary Clock implementation matching reference app
const BCD_BIT_WEIGHTS = [8, 4, 2, 1] as const;

function getBinaryClockDigits(date: Date): readonly number[] {
  const hours = String(date.getHours()).padStart(2, "0");
  const minutes = String(date.getMinutes()).padStart(2, "0");
  const seconds = String(date.getSeconds()).padStart(2, "0");
  return `${hours}${minutes}${seconds}`.split("").map(Number);
}

function encodeBinaryClock(date: Date): (0 | 1)[][] {
  const digits = getBinaryClockDigits(date);
  return BCD_BIT_WEIGHTS.map((weight) =>
    digits.map((digit) => ((digit & weight) === weight ? 1 : 0)),
  );
}

function formatBinaryClockTime(date: Date): string {
  return [date.getHours(), date.getMinutes(), date.getSeconds()]
    .map((part) => String(part).padStart(2, "0"))
    .join(":");
}

function BinaryClock({ date, dateLabel }: { date: Date; dateLabel: string }) {
  const rows = encodeBinaryClock(date);
  const timeLabel = formatBinaryClockTime(date);
  const timeParts = [
    [0, 1],
    [2, 3],
    [4, 5],
  ] as const;

  return (
    <div className="home-binary-clock">
      <h1 className="home-binary-clock-heading">
        <time
          className="home-binary-clock-time"
          dateTime={date.toISOString()}
          aria-label={`Binary clock, ${timeLabel}, ${dateLabel}`}
        >
          <span className="home-binary-clock-grid" aria-hidden="true">
            {timeParts.map((digitIndices, partIndex) => (
              <span className="home-binary-clock-part" key={partIndex}>
                <span className="home-binary-clock-pair">
                  {digitIndices.map((digitIndex) => (
                    <span className="home-binary-clock-digit" key={digitIndex}>
                      {rows.map((row, bitIndex) => (
                        <span
                          className={`home-binary-clock-cell${row[digitIndex] === 1 ? " is-on" : ""}`}
                          key={bitIndex}
                        />
                      ))}
                    </span>
                  ))}
                </span>
              </span>
            ))}
          </span>
        </time>
      </h1>
      <p
        className="home-greeting-subline home-binary-clock-date"
        aria-hidden="true"
      >
        {dateLabel}
      </p>
    </div>
  );
}
