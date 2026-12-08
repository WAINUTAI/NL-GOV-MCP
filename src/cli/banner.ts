/**
 * The welcome screen of `nlgov` without a command, in a terminal: the NL-GOV-MCP
 * building on its app-icon tile, the version, the maker and where the tools run.
 * In an interactive terminal it plays once, in under a second: the building rises
 * from its base, the blue dot lights, a streak of light passes over the tile and
 * the lines appear one by one. Scripts, pipes, CI, agents and `--help` get no
 * animation, and without colour the plain building in text.
 */

type Rgb = [number, number, number];

export type ColorMode = "none" | "256" | "truecolor";

/** Brand colours of the NL-GOV-MCP logo (icon-tile.svg). */
const NAVY = "#10112A";
const WHITE = "#F6F6FF";
const BLUE = "#2B40F5";
/** Tile shading, the dot's flash and the light streak (truecolor only). */
const NAVY_CORE = "#262B6E";
const NAVY_EDGE = "#0A0B1D";
const STREAK = "#3A43A8";
const FLASH = "#8E9AFF";
/** Blue that reads on dark and light terminals, for the frame and "WAINUT". */
const ACCENT = "#6E7BFF";
const GREY = "#8C8EA5";

/**
 * Colour support of the terminal: NO_COLOR turns it off (no-color.org),
 * FORCE_COLOR turns it on; truecolor where the terminal says so (COLORTERM) or is
 * known to have it (Windows Terminal, VS Code), else 256 colours, which macOS
 * Terminal and most others have.
 */
export function colorMode(env: NodeJS.ProcessEnv, isTTY: boolean): ColorMode {
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== "") return "none";
  const forced = env.FORCE_COLOR !== undefined && env.FORCE_COLOR !== "0" && env.FORCE_COLOR !== "false";
  if (!isTTY && !forced) return "none";
  if (env.TERM === "dumb" && !forced) return "none";
  const colorterm = (env.COLORTERM ?? "").toLowerCase();
  if (colorterm === "truecolor" || colorterm === "24bit" || env.WT_SESSION || env.TERM_PROGRAM === "vscode") {
    return "truecolor";
  }
  return "256";
}

/** Environment variables that coding agents set; they get the screen without animation. */
const AGENT_ENV = ["CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "CODEX_SANDBOX", "CODEX_CI", "CODEX_THREAD_ID", "CURSOR_AGENT", "GEMINI_CLI"];

/**
 * Whether the welcome screen may animate: only for a person at an interactive
 * terminal with colour, so never in CI, under an agent, with NO_COLOR or with
 * NLGOV_NO_ANIMATION=1.
 */
export function canAnimate(env: NodeJS.ProcessEnv, mode: ColorMode, stdinIsTTY: boolean): boolean {
  if (mode === "none" || !stdinIsTTY) return false;
  if (env.CI || env.NLGOV_NO_ANIMATION === "1") return false;
  return !AGENT_ENV.some((name) => env[name]);
}

// ------------------------------------------------------------------ colour

const hexToRgb = (hex: string): Rgb => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb;
const rgbToHex = (rgb: number[]): string =>
  `#${rgb.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("").toUpperCase()}`;
const mix = (a: string, b: string, t: number): string => {
  const A = hexToRgb(a);
  const B = hexToRgb(b);
  return rgbToHex(A.map((v, i) => v + (B[i] - v) * t));
};
const clamp = (v: number, lo = 0, hi = 1): number => Math.max(lo, Math.min(hi, v));
const ease = (t: number): number => {
  const x = clamp(t);
  return x * x * (3 - 2 * x);
};

/** CIE Lab, to pick the nearest of the 256 colours by eye rather than by numbers. */
function lab([r, g, b]: Rgb): [number, number, number] {
  const lin = (c: number) => ((c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const R = lin(r), G = lin(g), B = lin(b);
  const f = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : ((24389 / 27) * t + 16) / 116);
  const x = f((R * 0.4124 + G * 0.3576 + B * 0.1805) / 0.95047);
  const y = f(R * 0.2126 + G * 0.7152 + B * 0.0722);
  const z = f((R * 0.0193 + G * 0.1192 + B * 0.9505) / 1.08883);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

let palette: Array<{ index: number; lab: [number, number, number] }> | undefined;
/**
 * Fixed picks where the nearest by Lab reads wrong: the brand blue as 21 keeps it
 * full and blue, and the navy of the tile as 17 stays blue instead of turning grey.
 */
const FIXED_256 = new Map<string, number>([[BLUE, 21], [WHITE, 231], [NAVY, 17]]);

function to256(hex: string): number {
  const fixed = FIXED_256.get(hex);
  if (fixed !== undefined) return fixed;
  if (!palette) {
    const steps = [0, 95, 135, 175, 215, 255];
    palette = [];
    for (let i = 16; i < 256; i++) {
      const n = i - 16;
      const rgb: Rgb = i < 232 ? [steps[Math.floor(n / 36)], steps[Math.floor(n / 6) % 6], steps[n % 6]] : [8 + (i - 232) * 10, 8 + (i - 232) * 10, 8 + (i - 232) * 10];
      palette.push({ index: i, lab: lab(rgb) });
    }
  }
  const L = lab(hexToRgb(hex));
  let best = 16;
  let distance = Infinity;
  for (const p of palette) {
    const d = (p.lab[0] - L[0]) ** 2 + (p.lab[1] - L[1]) ** 2 + (p.lab[2] - L[2]) ** 2;
    if (d < distance) {
      distance = d;
      best = p.index;
    }
  }
  FIXED_256.set(hex, best);
  return best;
}

const RESET = "\x1b[0m";
const fgCode = (hex: string, mode: ColorMode): string =>
  mode === "truecolor" ? `\x1b[38;2;${hexToRgb(hex).join(";")}m` : `\x1b[38;5;${to256(hex)}m`;
const bgCode = (hex: string, mode: ColorMode): string =>
  mode === "truecolor" ? `\x1b[48;2;${hexToRgb(hex).join(";")}m` : `\x1b[48;5;${to256(hex)}m`;

function painter(mode: ColorMode) {
  const wrap = (open: string, close: string) => (text: string): string => (mode === "none" || text === "" ? text : `${open}${text}${close}`);
  const colour = (hex: string) => (text: string): string => wrap(mode === "none" ? "" : fgCode(hex, mode), "\x1b[39m")(text);
  return {
    accent: colour(ACCENT),
    grey: colour(GREY),
    bold: wrap("\x1b[1m", "\x1b[22m"),
  };
}

// ------------------------------------------------------------------ the tile

/**
 * The building of icon-negative.svg at 18 x 18 pixels (two per terminal cell, one
 * above the other): coverage per pixel as two hex digits, and the part each pixel
 * belongs to: p pediment, c columns, b base, d the blue dot.
 */
const LOGO = {
  cols: 18,
  rows: 18,
  alpha: [
    "0000000000001c78cfcf781c000000000000",
    "0000001464c3ffffffffffffc36414000000",
    "0854aff7fffffffffffffffffffff7af5408",
    "bbffffffffffffe72424e7ffffffffffffbb",
    "188fff930083ff9f00009fff830093ff8f18",
    "0080ff400040ff9f00009fff400040ff8000",
    "0080ff400040ff9f00009fff400040ff8000",
    "0080ff400040ff9f00009fff400040ff8000",
    "0080ff400040ff9f00009fff400040ff8000",
    "0080ff400040ff9f00009fff400040ff8000",
    "0080ff400040ff9f00009fff400040ff8000",
    "0080ff400040ff9f00009fff400040ff8000",
    "0080ff400040ff9f00009fff400040ff8000",
    "0080ff400040ff9f00009fff400040ff8000",
    "afdfffffffffffffffffffffffffffffdfaf",
    "ffffffffffffffffffffffffffffffffffff",
    "ffffffffffffffffffffffffffffffffffff",
    "9bffffffffffffffffffffffffffffffff9b",
  ],
  region: [
    "      pppppp      ",
    "   pppppppppppp   ",
    "pppppppppppppppppp",
    "pppppppppppppppppp",
    "pccc ccc  ccc cccp",
    " ccc ccc  ccc ccc ",
    " ccc ccc  ccc ccc ",
    " ccc ccc  ccc ccc ",
    " ccc ccc  ccc ccc ",
    " ccc ccc  ccc ccc ",
    " ccc ccc  ccc ccc ",
    " ccc ccc  ccc ccc ",
    " ccc ccc  ccc ccc ",
    " ccc ccc  ccc ccc ",
    "bbbbbbbbbbbbbbbbbb",
    "bddbbbbbbbbbbbbbbb",
    "bddbbbbbbbbbbbbbbb",
    "bbbbbbbbbbbbbbbbbb",
  ],
};

const MARK_X = 3;
const MARK_Y = 2;
const TILE_W = LOGO.cols + 2 * MARK_X; // 24 columns
const TILE_H = LOGO.rows + 2 * MARK_Y; // 22 pixels, 11 rows
const TILE_ROWS = TILE_H / 2;
const RADIUS = 5;

function inTile(x: number, y: number): boolean {
  const cx = x < RADIUS ? RADIUS : x >= TILE_W - RADIUS ? TILE_W - RADIUS : null;
  const cy = y < RADIUS ? RADIUS : y >= TILE_H - RADIUS ? TILE_H - RADIUS : null;
  if (cx === null || cy === null) return true;
  return Math.hypot(x + 0.5 - cx, y + 0.5 - cy) <= RADIUS;
}

function markAt(x: number, y: number): [number, string] {
  const mx = x - MARK_X;
  const my = y - MARK_Y;
  if (mx < 0 || my < 0 || mx >= LOGO.cols || my >= LOGO.rows) return [0, " "];
  return [parseInt(LOGO.alpha[my].slice(2 * mx, 2 * mx + 2), 16), LOGO.region[my][mx]];
}

/** One moment of the animation. */
interface Moment {
  /** How far the building has risen, from 0 (nothing lit) to 1 (all lit). */
  rise: number;
  /** The blue dot: 0 off, 1 on; between 0.5 and 1 it flashes brighter. */
  dot: number;
  /** Position of the light streak over the tile (0..1), or null. */
  streak: number | null;
  /** How many of the text lines are showing. */
  lines: number;
  /** Whether the examples under the card are showing. */
  tips: boolean;
}

const GHOST = 0.14;
const FINAL: Moment = { rise: 1, dot: 1, streak: null, lines: Infinity, tips: true };

/** Colour of one pixel of the tile, or null outside it. */
function tilePixel(x: number, y: number, m: Moment, mode: ColorMode): string | null {
  if (!inTile(x, y)) return null;
  let base = NAVY;
  if (mode === "truecolor") {
    // light in the middle of the tile, darker to the edge, as in the app icon's depth
    const d = Math.hypot((x + 0.5 - TILE_W / 2) / (TILE_W / 2), (y + 0.5 - TILE_H * 0.45) / (TILE_H / 2));
    base = d < 0.6 ? mix(NAVY_CORE, NAVY, d / 0.6) : mix(NAVY, NAVY_EDGE, clamp((d - 0.6) / 0.8) * 0.8);
    if (m.streak !== null) {
      const p = (x + 0.5 + (y + 0.5) * 0.6) / (TILE_W + TILE_H * 0.6);
      const k = clamp(1 - Math.abs(p - m.streak) / 0.14);
      if (k > 0) base = mix(base, STREAK, ease(k) * 0.9);
    }
  }
  const [alpha, part] = markAt(x, y);
  // hard edges: at this size anti-aliasing turns the columns into grey stripes
  if (alpha < 128) return base;
  // the building rises from the ground: a pixel lights once the front has passed its height
  const height = (LOGO.rows - 1 - (y - MARK_Y)) / (LOGO.rows - 1);
  const lit = m.rise >= 1 ? 1 : GHOST + (1 - GHOST) * ease((m.rise * 1.15 - height) / 0.15);
  const level = mode === "truecolor" ? lit : lit >= 0.999 ? 1 : lit > 0.5 ? 0.55 : 0.2;
  if (part === "d") {
    if (m.dot <= 0) return mix(base, WHITE, level);
    if (m.dot >= 1 || mode !== "truecolor") return BLUE;
    return m.dot < 0.5 ? mix(WHITE, FLASH, m.dot * 2) : mix(FLASH, BLUE, (m.dot - 0.5) * 2);
  }
  return mix(base, WHITE, level);
}

/** The tile as rows of half blocks, each exactly TILE_W columns wide. */
function tileRows(m: Moment, mode: ColorMode): string[] {
  const rows: string[] = [];
  for (let r = 0; r < TILE_ROWS; r++) {
    let out = "";
    let fg: string | null = null;
    let bg: string | null | undefined;
    const setFg = (hex: string) => {
      if (hex !== fg) {
        out += fgCode(hex, mode);
        fg = hex;
      }
    };
    const setBg = (hex: string | null) => {
      if (hex !== bg) {
        out += hex ? bgCode(hex, mode) : "\x1b[49m";
        bg = hex;
      }
    };
    for (let x = 0; x < TILE_W; x++) {
      const top = tilePixel(x, 2 * r, m, mode);
      const bottom = tilePixel(x, 2 * r + 1, m, mode);
      if (top === bottom) {
        setBg(top);
        out += " ";
      } else if (top && bottom) {
        setFg(top);
        setBg(bottom);
        out += "▀";
      } else if (top) {
        setBg(null);
        setFg(top);
        out += "▀";
      } else {
        setBg(null);
        setFg(bottom as string);
        out += "▄";
      }
    }
    rows.push(out + RESET);
  }
  return rows;
}

// ------------------------------------------------------------------ layout

/** Visible width: without colour codes. */
function visible(text: string): number {
  // eslint-disable-next-line no-control-regex
  return [...text.replace(/\x1b\[[0-9;]*m/g, "")].length;
}

function padRight(text: string, width: number): string {
  return text + " ".repeat(Math.max(0, width - visible(text)));
}

/** Cuts plain text to width characters, with an ellipsis. */
const clip = (text: string, width: number): string =>
  [...text].length <= width ? text : `${[...text].slice(0, Math.max(0, width - 1)).join("")}…`;

/** Splits "url (profile x)" over two lines when it does not fit on one. */
function splitTarget(target: string, width: number): [string, string] {
  if ([...target].length <= width) return [target, ""];
  const at = target.lastIndexOf(" (");
  if (at > 0) return [clip(target.slice(0, at), width), clip(target.slice(at + 1), width)];
  return [clip(target, width), ""];
}

export interface WelcomeOptions {
  version: string;
  /** Where the tools would run, e.g. "local, in this process" or "https://host/api/mcp (profile team)". */
  target: string;
  mode: ColorMode;
  /** Terminal width; nothing is drawn wider. */
  columns?: number;
}

const PAD_L = 2;
const GAP = 3;
const PAD_R = 2;
/** Never wider: a line of exactly 80 makes some consoles add an empty line. */
const MAX_CARD = 78;
const LABEL = "source  ";

/** The examples under the card. */
function tipLines(p: ReturnType<typeof painter>, columns: number): string[] {
  const examples: Array<[string, string, string]> = [
    ["nlgov ask", '"inwoners Utrecht"', "ask in plain words"],
    ["nlgov tools", "rechtspraak", "find a tool"],
    ["nlgov help", "nl_gov_ask", "see its parameters"],
    ["nlgov --help", "", "all commands and options"],
  ];
  return [
    `  ${p.grey("Try")}`,
    ...examples.map(([command, arg, what]) => {
      const call = `${p.accent(command)}${arg ? ` ${arg}` : ""}`;
      // The explanations need about 64 columns; a narrow terminal gets the commands alone.
      return columns >= 64 ? `    ${padRight(call, 34)}${p.grey(what)}` : `    ${call}`;
    }),
  ];
}

/** The text next to the building, one entry per tile row. */
function cardText(options: WelcomeOptions, p: ReturnType<typeof painter>, width: number): string[] {
  const [where, detail] = splitTarget(options.target, width - LABEL.length);
  const rows = new Array<string>(TILE_ROWS).fill("");
  rows[2] = `${p.bold("NL-GOV-MCP")}  ${p.grey(`v${options.version}`)}`;
  rows[3] = clip("Dutch government open data, one command away", width);
  rows[5] = `${p.grey("by")} ${p.bold(p.accent("WAINUT"))}${p.accent(".ai")}`;
  rows[7] = `${p.grey(LABEL)}${where}`;
  if (detail) rows[8] = `${" ".repeat(LABEL.length)}${detail}`;
  return rows;
}

/** The order in which the text rows appear. */
const LINE_ORDER = [2, 3, 5, 7, 8];

function renderCard(options: WelcomeOptions, m: Moment): string[] | null {
  const columns = options.columns ?? 100;
  const p = painter(options.mode);
  const textMax = MAX_CARD - 2 - PAD_L - TILE_W - GAP - PAD_R;
  const text = cardText(options, p, textMax);
  const textW = Math.min(textMax, Math.max(...text.map(visible)));
  const cardW = 2 + PAD_L + TILE_W + GAP + textW + PAD_R;
  if (cardW + 1 > columns) return null;
  const shown = new Set(LINE_ORDER.slice(0, m.lines));
  const tile = tileRows(m, options.mode);
  const frame = (s: string) => `${fgCode(ACCENT, options.mode)}${s}\x1b[39m`;
  const card = [frame(`╭${"─".repeat(cardW - 2)}╮`)];
  for (let r = 0; r < TILE_ROWS; r++) {
    const right = padRight(shown.has(r) ? text[r] : "", textW);
    card.push(`${frame("│")}${" ".repeat(PAD_L)}${tile[r]}${" ".repeat(GAP)}${right}${" ".repeat(PAD_R)}${frame("│")}`);
  }
  card.push(frame(`╰${"─".repeat(cardW - 2)}╯`));
  const tips = tipLines(p, columns);
  return [...card, "", ...(m.tips ? tips : tips.map(() => "")), ""];
}

/**
 * The building in text, for terminals without colour: pediment, the front with
 * three arched openings (the middle one higher) and the base with the dot ("o").
 */
const TEXT_LOGO = [
  "      ▄▄▄███▄▄▄      ",
  "▄▄▄███████████████▄▄▄",
  "  ████████▀████████  ",
  "  ██▀ ▀██   ██▀ ▀██  ",
  "  ██   ██   ██   ██  ",
  "  ██   ██   ██   ██  ",
  "▄▄██▄▄▄██▄▄▄██▄▄▄██▄▄",
  "███o█████████████████",
];

/** Without colour, or where the card does not fit: a frame with text, and the text building if it fits. */
function plainScreen(options: WelcomeOptions): string[] {
  const p = painter(options.mode);
  const columns = options.columns ?? 100;
  // room inside the frame; only plain text is cut, never a line with colour codes
  const room = Math.max(12, columns - 8);
  const text = [
    "",
    `${p.bold("NL-GOV-MCP")}  ${p.grey(`v${options.version}`)}`,
    clip("Dutch government open data, one command away", room),
    "",
    `${p.grey("by")} ${p.bold(p.accent("WAINUT"))}${p.accent(".ai")}`,
    "",
    `${p.grey("source")}  ${clip(options.target, room - 8)}`,
    "",
  ];
  const logo = TEXT_LOGO.map((row) => row.replace("o", "●"));
  const withLogo = logo.map((row, i) => `${row}   ${text[i] ?? ""}`);
  const fits = options.mode === "none" && Math.max(...withLogo.map(visible)) + 7 <= columns;
  const rows = fits ? withLogo : text.slice(1, -1);
  const width = Math.max(...rows.map(visible)) + 2;
  const frame = p.accent;
  const line = (content: string): string => `${frame("│")} ${padRight(content, width)} ${frame("│")}`;
  return [
    frame(`╭${"─".repeat(width + 2)}╮`),
    line(""),
    ...rows.map((row) => line(` ${row}`)),
    line(""),
    frame(`╰${"─".repeat(width + 2)}╯`),
    "",
    ...tipLines(p, columns),
    "",
  ];
}

/** The welcome screen as it stands at the end. */
export function welcomeScreen(options: WelcomeOptions): string {
  const card = options.mode === "none" ? null : renderCard(options, FINAL);
  return `${(card ?? plainScreen(options)).join("\n")}\n`;
}

// ------------------------------------------------------------------ animation

export interface Frame {
  text: string;
  /** Milliseconds this frame stays before the next one. */
  delay: number;
}

const STEP = 40;
const END = 920;

/** The moment at ms milliseconds after the start. */
function momentAt(ms: number): Moment {
  const streak = (ms - 520) / 340;
  let lines = 0;
  for (const at of [500, 560, 640, 720, 760]) if (ms >= at) lines++;
  return {
    rise: clamp((ms - 40) / 420),
    dot: ms < 480 ? 0 : clamp((ms - 480) / 160),
    streak: streak > 0 && streak < 1 ? -0.2 + 1.4 * streak : null,
    lines,
    tips: ms >= 840,
  };
}

/**
 * The frames of the animation, the last one equal to welcomeScreen(); null where
 * there is nothing to animate (no colour, or the card does not fit).
 */
export function welcomeFrames(options: WelcomeOptions): Frame[] | null {
  if (options.mode === "none" || renderCard(options, FINAL) === null) return null;
  const frames: Frame[] = [];
  for (let ms = 0; ms < END; ms += STEP) {
    frames.push({ text: `${(renderCard(options, momentAt(ms)) as string[]).join("\n")}\n`, delay: STEP });
  }
  frames.push({ text: welcomeScreen(options), delay: 0 });
  return frames;
}

interface TerminalWriter {
  write(chunk: string): unknown;
}

/**
 * Plays the frames in place: each frame is drawn over the previous one. The cursor
 * is hidden meanwhile and always shown again, also on Ctrl+C.
 */
export async function playFrames(frames: Frame[], stream: TerminalWriter, sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))): Promise<void> {
  const restore = () => {
    stream.write("\x1b[0m\x1b[?25h");
  };
  const onInterrupt = () => {
    restore();
    process.exit(130);
  };
  process.once("SIGINT", onInterrupt);
  process.once("exit", restore);
  stream.write("\x1b[?25l");
  try {
    let previous = 0;
    // a fixed clock, so the small delays of timers (about 15 ms on Windows) do not add up
    let due = performance.now();
    for (const frame of frames) {
      if (previous > 0) stream.write(`\x1b[${previous}A\r`);
      stream.write(frame.text);
      previous = frame.text.split("\n").length - 1;
      if (frame.delay > 0) {
        due += frame.delay;
        await sleep(Math.max(0, due - performance.now()));
      }
    }
  } finally {
    restore();
    process.removeListener("SIGINT", onInterrupt);
    process.removeListener("exit", restore);
  }
}
