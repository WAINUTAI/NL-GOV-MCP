/**
 * The welcome screen of `nlgov` without a command, in a terminal: the NL-GOV-MCP
 * building in its brand colours, the version and where the tools run. Only for
 * people at a terminal; scripts, pipes and `--help` get the plain help text.
 */

/** Brand colours of the NL-GOV-MCP logo; the blue is lightened to read on dark terminals. */
const WHITE: Rgb = [246, 246, 255];
const BLUE: Rgb = [43, 64, 245];
// BLUE stays for the dot, which sits on white; text and the frame use BLUE_TEXT.
const BLUE_TEXT: Rgb = [110, 125, 255];
const GREY: Rgb = [140, 142, 165];

type Rgb = [number, number, number];

export type ColorMode = "none" | "256" | "truecolor";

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

/** Nearest colour of the 6x6x6 cube of the 256-colour palette. */
function to256([r, g, b]: Rgb): number {
  const step = (v: number): number => (v < 48 ? 0 : v < 115 ? 1 : Math.min(5, Math.round((v - 35) / 40)));
  return 16 + 36 * step(r) + 6 * step(g) + step(b);
}

function painter(mode: ColorMode) {
  const fg = (rgb: Rgb) => (text: string): string => {
    if (mode === "none" || text === "") return text;
    const code = mode === "truecolor" ? `38;2;${rgb.join(";")}` : `38;5;${to256(rgb)}`;
    return `\x1b[${code}m${text}\x1b[39m`;
  };
  return {
    white: fg(WHITE),
    /** The blue dot on the white base: a blue disc on a white cell. */
    dot: (): string => {
      if (mode === "none") return "●";
      const bg = mode === "truecolor" ? `48;2;${WHITE.join(";")}` : `48;5;${to256(WHITE)}`;
      const fgc = mode === "truecolor" ? `38;2;${BLUE.join(";")}` : `38;5;${to256(BLUE)}`;
      return `\x1b[${bg};${fgc}m●\x1b[39;49m`;
    },
    accent: fg(BLUE_TEXT),
    grey: fg(GREY),
    bold: (text: string): string => (mode === "none" ? text : `\x1b[1m${text}\x1b[22m`),
  };
}

/**
 * The building of the logo in half blocks (two pixels per cell): the pediment,
 * the white front with three arched openings (the middle one higher) and the
 * base with the blue dot, which "o" marks.
 */
const LOGO = [
  "      ▄▄▄███▄▄▄      ",
  "▄▄▄███████████████▄▄▄",
  "  ████████▀████████  ",
  "  ██▀ ▀██   ██▀ ▀██  ",
  "  ██   ██   ██   ██  ",
  "  ██   ██   ██   ██  ",
  "▄▄██▄▄▄██▄▄▄██▄▄▄██▄▄",
  "███o█████████████████",
];

/** Visible width: without colour codes. */
function visible(text: string): number {
  // eslint-disable-next-line no-control-regex
  return [...text.replace(/\x1b\[[0-9;]*m/g, "")].length;
}

function padRight(text: string, width: number): string {
  return text + " ".repeat(Math.max(0, width - visible(text)));
}

export interface WelcomeOptions {
  version: string;
  /** Where the tools would run, e.g. "local" or "https://host/api/mcp (profile team)". */
  target: string;
  mode: ColorMode;
  /** Terminal width; the box keeps to it. */
  columns?: number;
}

export function welcomeScreen(options: WelcomeOptions): string {
  const p = painter(options.mode);
  const logo = LOGO.map((row) => {
    const [before, after] = row.split("o");
    return after === undefined ? p.white(row) : p.white(before) + p.dot() + p.white(after);
  });

  const text = [
    "",
    `${p.bold(p.white("NL-GOV-MCP"))}  ${p.grey(`v${options.version}`)}`,
    p.white("Dutch government open data, one command away"),
    "",
    `${p.grey("by")} ${p.bold(p.accent("WAINUT"))}${p.accent(".ai")}`,
    "",
    `${p.grey("source")}  ${p.white(options.target)}`,
    "",
  ];

  const gap = "   ";
  const withLogo = logo.map((row, i) => `${row}${gap}${text[i] ?? ""}`);
  // A narrow terminal gets the text without the building, rather than a broken box.
  const fits = Math.max(...withLogo.map(visible)) + 7 <= (options.columns ?? 100);
  const rows = fits ? withLogo : text.slice(1, -1);
  const width = Math.max(...rows.map(visible)) + 2;

  const top = p.accent(`╭${"─".repeat(width + 2)}╮`);
  const bottom = p.accent(`╰${"─".repeat(width + 2)}╯`);
  const side = p.accent("│");
  const line = (content: string): string => `${side} ${padRight(content, width)} ${side}`;

  const box = [top, line(""), ...rows.map((row) => line(` ${row}`)), line(""), bottom];

  const examples: Array<[string, string, string]> = [
    ["nlgov ask", '"inwoners Utrecht"', "ask in plain words"],
    ["nlgov tools", "rechtspraak", "find a tool"],
    ["nlgov help", "nl_gov_ask", "see its parameters"],
    ["nlgov --help", "", "all commands and options"],
  ];
  const tips = [
    "",
    `  ${p.grey("Try")}`,
    ...examples.map(([command, arg, what]) => {
      const call = `${p.accent(command)}${arg ? ` ${p.white(arg)}` : ""}`;
      // The explanations need about 64 columns; a narrow terminal gets the commands alone.
      return (options.columns ?? 100) >= 64 ? `    ${padRight(call, 34)}${p.grey(what)}` : `    ${call}`;
    }),
    "",
  ];

  return `${[...box, ...tips].join("\n")}\n`;
}
