import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { runCli, tempDir } from "./helpers/cli.js";

// Local mode runs the real server in-process. Every call here is a dry run or a
// tools/list, so nothing goes to the network.
const dir = tempDir();
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("local mode, in-process", () => {
  it("lists tools including nl_gov_ask, with one provenance line on stderr", async () => {
    const out = await runCli(dir, ["tools"]);
    expect(out.code).toBe(0);
    expect(out.stdout).toMatch(/^nl_gov_ask\s+Use this when the best source is unclear/m);
    for (const line of out.stdout.trimEnd().split("\n")) expect(line.length).toBeLessThanOrEqual(100);
    expect(out.stderr).toMatch(/^source: local \(nl-gov-mcp \d+\.\d+\.\d+\)\n$/);
  }, 30_000);

  it("filters tools and prints JSON", async () => {
    const out = await runCli(dir, ["tools", "TENDERNED", "--json", "--quiet"]);
    expect(out.code).toBe(0);
    expect(out.stderr).toBe("");
    const tools = JSON.parse(out.stdout) as Array<{ name: string; description: string }>;
    expect(tools.length).toBeGreaterThan(0);
    expect(tools.every((t) => /tenderned/i.test(t.name + t.description))).toBe(true);
  }, 30_000);

  it("renders the parameters of a real tool", async () => {
    const out = await runCli(dir, ["help", "nl_gov_ask"]);
    expect(out.code).toBe(0);
    expect(out.stdout).toMatch(/^nl_gov_ask\n/);
    expect(out.stdout).toMatch(/--question {2}\(string, required\)/);
    expect(out.stdout).toMatch(/--dry-run {2}\(boolean, optional, default false\) {2}\[dryRun\]/);
    expect(out.stdout).toMatch(/one of: json, csv, geojson, markdown_table/);
    expect(out.stdout).toMatch(/nlgov call nl_gov_ask --question "<question>"/);
    const viaCall = await runCli(dir, ["call", "nl_gov_ask", "--help", "--quiet"]);
    expect(viaCall.stdout).toBe(out.stdout);
  }, 30_000);

  it("calls nl_gov_ask as a dry run and returns planned_requests", async () => {
    const out = await runCli(dir, ["call", "nl_gov_ask", "--question", "inwoners Utrecht", "--dry-run", "--json"]);
    expect(out.code).toBe(0);
    const body = JSON.parse(out.stdout) as { dry_run: boolean; planned_requests: Array<{ connector: string }> };
    expect(body.dry_run).toBe(true);
    expect(body.planned_requests.length).toBeGreaterThan(0);
    expect(out.stderr.match(/^source: /gm)).toHaveLength(1);
  }, 30_000);

  it("ask maps to nl_gov_ask and --args - reads stdin", async () => {
    const ask = await runCli(dir, ["ask", "inwoners", "Utrecht", "--dry-run", "--top", "3", "--quiet"]);
    expect(ask.code).toBe(0);
    expect(JSON.parse(ask.stdout).planned_requests[0].params.top).toBe(3);

    const viaStdin = await runCli(dir, ["call", "nl_gov_ask", "--args", "-", "--quiet"], {
      stdin: JSON.stringify({ question: "inwoners Utrecht", dryRun: true }),
    });
    expect(viaStdin.code).toBe(0);
    expect(JSON.parse(viaStdin.stdout).dry_run).toBe(true);
  }, 30_000);

  it("reports a tool error with exit 1 and usage errors with exit 2", async () => {
    const toolError = await runCli(dir, ["call", "nl_gov_ask", "--args", '{"question":""}', "--quiet"]);
    expect(toolError.code).toBe(1);
    expect(toolError.stdout).toBe("");
    expect(toolError.stderr).toMatch(/question is leeg/);

    const unknownTool = await runCli(dir, ["call", "nl_gov_aks", "--question", "x"]);
    expect(unknownTool.code).toBe(2);
    expect(unknownTool.stderr).toMatch(/Did you mean nl_gov_ask/);

    expect((await runCli(dir, ["ask"])).code).toBe(2);
    expect((await runCli(dir, ["ask", "x", "--format", "xml"])).code).toBe(2);
    expect((await runCli(dir, ["bogus"])).code).toBe(2);
  }, 30_000);

  it("status shows the server, the tool count and only the names of set keys", async () => {
    const out = await runCli(dir, ["status", "--json", "--quiet"], { env: { DSO_API_KEY: "dso-secret-value", OTHER: "x" } });
    expect(out.code).toBe(0);
    const status = JSON.parse(out.stdout) as Record<string, unknown>;
    expect(status).toMatchObject({ target: "local", server: { name: "nl-gov-mcp" }, keys_set: ["DSO_API_KEY"] });
    expect(status.tools as number).toBeGreaterThan(50);
    expect(out.stdout).not.toContain("dso-secret-value");
  }, 30_000);

  it("prints global help and the version without connecting", async () => {
    const help = await runCli(dir, ["--help"]);
    expect(help.code).toBe(0);
    expect(help.stdout).toMatch(/Target \(first match wins/);
    expect(help.stderr).toBe("");
    expect((await runCli(dir, ["--version"])).stdout).toMatch(/^nlgov \d+\.\d+\.\d+\n$/);
    expect((await runCli(dir, ["ask", "--help"])).stdout).toMatch(/Usage: nlgov ask/);
  });

  it("rejects an unknown global option without a command instead of printing help", async () => {
    const typo = await runCli(dir, ["--josn"]);
    expect(typo.code).toBe(2);
    expect(typo.stdout).toBe("");
    expect(typo.stderr).toMatch(/Unknown option "--josn"\. Did you mean --json/);
    expect((await runCli(dir, ["-x"])).code).toBe(2);
  });
});

describe("entry point", () => {
  it("runs as a process and exits with the code", () => {
    const entry = path.resolve("src/cli/index.ts");
    const env = { ...process.env, NLGOV_CONFIG_DIR: dir, NODE_OPTIONS: "--no-deprecation" };
    const version = spawnSync(process.execPath, ["--import", "tsx", entry, "--version"], { env, encoding: "utf8", timeout: 30_000 });
    expect(version.status).toBe(0);
    expect(version.stdout).toMatch(/^nlgov \d+\.\d+\.\d+/);
    const bad = spawnSync(process.execPath, ["--import", "tsx", entry, "bogus"], { env, encoding: "utf8", timeout: 30_000 });
    expect(bad.status).toBe(2);
    expect(bad.stderr).toMatch(/Unknown command "bogus"/);
    // Node checks a file named after --env-file itself (exit 9); --dotenv reaches the CLI.
    const missing = spawnSync(process.execPath, ["--import", "tsx", entry, "--dotenv", path.join(dir, "missing.env"), "--version"], {
      env,
      encoding: "utf8",
      timeout: 30_000,
    });
    expect(missing.status).toBe(2);
    expect(missing.stderr).toMatch(/--dotenv: .*missing\.env does not exist/);
  }, 60_000);
});
