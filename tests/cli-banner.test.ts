import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { colorMode, welcomeScreen } from "../src/cli/banner.js";
import { run } from "../src/cli/run.js";

// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-9;]*m/;

function capture(isTTY: boolean, columns = 100) {
  let out = "";
  let err = "";
  return {
    io: {
      stdout: { isTTY, columns, write: (s: string) => ((out += s), true) },
      stderr: { write: (s: string) => ((err += s), true) },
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
    for (const line of screen.split("\n")) expect([...line].length).toBeLessThanOrEqual(60);
  });

  it("colours in truecolor mode", () => {
    expect(welcomeScreen({ version: "1.0.0", target: "local", mode: "truecolor" })).toMatch(ANSI);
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

  it("shows the welcome screen in a terminal", async () => {
    const c = capture(true);
    const code = await run([], { ...c.io, env: env(), cwd: os.tmpdir() });
    expect(code).toBe(0);
    expect(c.out()).toContain("by WAINUT.ai");
    expect(c.out()).toContain("local, in this process");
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
