import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { canAnimate, colorMode, playFrames, welcomeFrames, welcomeScreen } from "../src/cli/banner.js";
import { run } from "../src/cli/run.js";

// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-9;]*m/;
const HIDE_CURSOR = "\x1b[?25l";
const SHOW_CURSOR = "\x1b[?25h";
const NL = "\n";

const plainText = (text: string): string => text.replace(new RegExp(ANSI.source, "g"), "");
const widest = (text: string): number => Math.max(...text.split(NL).map((line) => [...line].length));

function capture(isTTY: boolean, columns = 100, stdinIsTTY = false) {
  let out = "";
  let err = "";
  return {
    io: {
      stdout: { isTTY, columns, write: (s: string) => ((out += s), true) },
      stderr: { write: (s: string) => ((err += s), true) },
      stdin: Object.assign(new PassThrough(), { isTTY: stdinIsTTY }),
    },
    out: () => out,
    err: () => err,
  };
}

describe("colorMode", () => {
  it("is off for NO_COLOR, pipes and dumb terminals", () => {
    expect(colorMode({ NO_COLOR: "1", COLORTERM: "truecolor" }, true)).toBe("none");
    expect(colorMode({}, false)).toBe("none");
    expect(colorMode({ TERM: "dumb" }, true)).toBe("none");
  });

  it("uses truecolor where the terminal has it, else 256 colours", () => {
    expect(colorMode({ COLORTERM: "truecolor" }, true)).toBe("truecolor");
    expect(colorMode({ WT_SESSION: "x" }, true)).toBe("truecolor");
    expect(colorMode({ TERM_PROGRAM: "Apple_Terminal" }, true)).toBe("256");
    expect(colorMode({ FORCE_COLOR: "1" }, false)).toBe("256");
  });
});

describe("welcomeScreen", () => {
  it("shows the name, version, maker and target, without colour codes in mode none", () => {
    const screen = welcomeScreen({ version: "9.9.9", target: "local, in this process", mode: "none", columns: 100 });
    expect(screen).toContain("NL-GOV-MCP");
    expect(screen).toContain("v9.9.9");
    expect(screen).toContain("by WAINUT.ai");
    expect(screen).toContain("local, in this process");
    expect(screen).toContain("nlgov ask");
    expect(screen).not.toMatch(ANSI);
    // The building is drawn when it fits.
    expect(screen).toContain("██▀ ▀██");
  });

  it("drops the building in a narrow terminal and keeps every line within it", () => {
    const screen = welcomeScreen({ version: "1.0.0", target: "local", mode: "none", columns: 60 });
    expect(screen).not.toContain("██▀ ▀██");
    expect(widest(screen)).toBeLessThanOrEqual(60);
  });

  it("colours in truecolor mode", () => {
    expect(welcomeScreen({ version: "1.0.0", target: "local", mode: "truecolor" })).toMatch(ANSI);
  });

  it("puts the building on its tile in colour, within 78 columns, and splits a long target", () => {
    for (const mode of ["truecolor", "256"] as const) {
      const screen = plainText(welcomeScreen({ version: "1.0.0", target: "https://www.nlgovmcp.nl/api/mcp (profile team)", mode, columns: 80 }));
      expect(screen).toContain("▀");
      expect(screen).toContain("by WAINUT.ai");
      expect(screen).toContain("source  https://www.nlgovmcp.nl/api/mcp");
      expect(screen).toContain("(profile team)");
      expect(widest(screen)).toBeLessThanOrEqual(78);
    }
  });

  it("falls back to text without the building where the card does not fit", () => {
    const screen = plainText(welcomeScreen({ version: "1.0.0", target: "local", mode: "truecolor", columns: 70 }));
    expect(screen).not.toContain("▀");
    expect(screen).toContain("by WAINUT.ai");
    expect(widest(screen)).toBeLessThanOrEqual(70);
  });
});

describe("welcome animation", () => {
  const options = { version: "1.0.0", target: "local, in this process", mode: "truecolor" as const, columns: 100 };

  it("animates only for a person at an interactive terminal with colour", () => {
    expect(canAnimate({}, "truecolor", true)).toBe(true);
    expect(canAnimate({}, "256", true)).toBe(true);
    expect(canAnimate({}, "none", true)).toBe(false);
    expect(canAnimate({}, "truecolor", false)).toBe(false);
    expect(canAnimate({ CI: "true" }, "truecolor", true)).toBe(false);
    expect(canAnimate({ NLGOV_NO_ANIMATION: "1" }, "truecolor", true)).toBe(false);
    expect(canAnimate({ CLAUDECODE: "1" }, "truecolor", true)).toBe(false);
  });

  it("has frames of one height that end on the welcome screen, in under a second", () => {
    const frames = welcomeFrames(options) ?? [];
    expect(frames.length).toBeGreaterThan(10);
    expect(frames[frames.length - 1].text).toBe(welcomeScreen(options));
    expect(new Set(frames.map((f) => f.text.split(NL).length)).size).toBe(1);
    expect(frames.reduce((sum, f) => sum + f.delay, 0)).toBeLessThan(1000);
    // the first frame shows the building dimmed and none of the text yet
    expect(frames[0].text).not.toContain("NL-GOV-MCP");
  });

  it("has nothing to animate without colour or where the card does not fit", () => {
    expect(welcomeFrames({ ...options, mode: "none" })).toBeNull();
    expect(welcomeFrames({ ...options, columns: 60 })).toBeNull();
  });

  it("draws each frame over the last and shows the cursor again", async () => {
    let out = "";
    const frames = [{ text: `a${NL}b${NL}`, delay: 5 }, { text: `c${NL}d${NL}`, delay: 0 }];
    await playFrames(frames, { write: (s: string) => ((out += s), true) }, async () => {});
    expect(out.startsWith(HIDE_CURSOR)).toBe(true);
    expect(out).toContain(`a${NL}b${NL}\x1b[2A\rc${NL}d${NL}`);
    expect(out.endsWith(SHOW_CURSOR)).toBe(true);
  });
});

describe("nlgov without a command", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });
  const env = () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nlgov-banner-"));
    dirs.push(dir);
    return { NLGOV_CONFIG_DIR: path.join(dir, "cfg"), NO_COLOR: "1" };
  };
  const colourEnv = (extra: NodeJS.ProcessEnv = {}) => {
    const { NO_COLOR: _off, ...base } = env();
    return { ...base, COLORTERM: "truecolor", ...extra };
  };

  it("shows the welcome screen in a terminal", async () => {
    const c = capture(true);
    const code = await run([], { ...c.io, env: env(), cwd: os.tmpdir() });
    expect(code).toBe(0);
    expect(c.out()).toContain("by WAINUT.ai");
    expect(c.out()).toContain("local, in this process");
  });

  it("plays the animation at an interactive terminal with colour", async () => {
    const c = capture(true, 100, true);
    const code = await run([], { ...c.io, env: colourEnv(), cwd: os.tmpdir() });
    expect(code).toBe(0);
    expect(c.out().startsWith(HIDE_CURSOR)).toBe(true);
    expect(c.out()).toContain(SHOW_CURSOR);
    expect(plainText(c.out())).toContain("by WAINUT.ai");
  });

  it("does not animate under an agent or without an interactive stdin", async () => {
    for (const [stdinIsTTY, extra] of [[true, { CLAUDECODE: "1" }], [false, {}]] as const) {
      const c = capture(true, 100, stdinIsTTY);
      await run([], { ...c.io, env: colourEnv(extra), cwd: os.tmpdir() });
      expect(c.out()).not.toContain(HIDE_CURSOR);
      expect(plainText(c.out())).toContain("by WAINUT.ai");
    }
  });

  it("prints the plain help when piped and for --help", async () => {
    const piped = capture(false);
    expect(await run([], { ...piped.io, env: env(), cwd: os.tmpdir() })).toBe(0);
    expect(piped.out()).toMatch(/^nlgov - /);
    expect(piped.out()).not.toContain("by WAINUT");

    const help = capture(true);
    expect(await run(["--help"], { ...help.io, env: env(), cwd: os.tmpdir() })).toBe(0);
    expect(help.out()).toMatch(/^nlgov - /);
  });
});
