import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCli, startStub, tempDir, type Stub } from "./helpers/cli.js";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

async function setup(options: Parameters<typeof startStub>[0] = {}): Promise<{ dir: string; stub: Stub }> {
  const dir = tempDir();
  const stub = await startStub(options);
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }), () => stub.close());
  return { dir, stub };
}

describe("remote with a key", () => {
  it("sends x-api-key on every MCP request and prints the result", async () => {
    const { dir, stub } = await setup({ apiKey: "test-key-123" });
    const out = await runCli(dir, ["--url", stub.mcpUrl, "call", "echo", "--text", "huurrecht", "--count", "2", "--json"], {
      env: { NLGOV_MCP_KEY: "test-key-123" },
    });
    expect(out.stderr).toBe(`source: ${stub.mcpUrl} (stub-mcp 9.9.9, key from NLGOV_MCP_KEY)\n`);
    expect(out.code).toBe(0);
    expect(JSON.parse(out.stdout)).toEqual({ echoed: { text: "huurrecht", count: 2 } });
    const posts = stub.requests.filter((r) => r.method === "POST");
    expect(posts.map((r) => JSON.parse(r.body).method)).toEqual(["initialize", "notifications/initialized", "tools/list", "tools/call"]);
    expect(stub.requests.every((r) => r.headers["x-api-key"] === "test-key-123")).toBe(true);
    expect(stub.requests.some((r) => r.headers.authorization)).toBe(false);
    expect(out.stdout + out.stderr).not.toContain("test-key-123");
  });

  it("uses a profile whose key comes from a named variable", async () => {
    const { dir, stub } = await setup({ apiKey: "profile-key-456" });
    expect((await runCli(dir, ["profile", "add", "svc", "--url", stub.mcpUrl, "--key-env", "SVC_KEY"])).code).toBe(0);
    const out = await runCli(dir, ["--profile", "svc", "tools"], { env: { SVC_KEY: "profile-key-456" } });
    expect(out.code).toBe(0);
    expect(out.stdout).toMatch(/^echo\s+Echo the arguments back\.\n$/);
    expect(out.stderr).toMatch(/profile svc, key from SVC_KEY/);
  });

  it("reaches the server through NLGOV_MCP_URL and reports isError with exit 1", async () => {
    const { dir, stub } = await setup();
    const out = await runCli(dir, ["call", "echo", "--text", "fail"], { env: { NLGOV_MCP_URL: stub.mcpUrl } });
    expect(out.code).toBe(1);
    expect(out.stdout).toBe("");
    expect(out.stderr).toMatch(/NLGOV_MCP_URL, no auth/);
    expect(out.stderr).toMatch(/echo failed on purpose/);
  });

  it("maps 401 to exit 3 with what to do, without echoing the key", async () => {
    const { dir, stub } = await setup({ apiKey: "right-key" });
    const noKey = await runCli(dir, ["--url", stub.mcpUrl, "tools"]);
    expect(noKey.code).toBe(3);
    expect(noKey.stderr).toMatch(/needs a key or sign-in \(401\)/);
    expect(noKey.stderr).toMatch(/NLGOV_MCP_KEY/);
    expect(noKey.stderr).toMatch(/nlgov login --profile/);

    const wrongKey = await runCli(dir, ["--url", stub.mcpUrl, "tools"], { env: { NLGOV_MCP_KEY: "wrong-key-789" } });
    expect(wrongKey.code).toBe(3);
    expect(wrongKey.stderr).toMatch(/refused the key from NLGOV_MCP_KEY \(401\)/);
    expect(wrongKey.stderr).not.toContain("wrong-key-789");
  });

  it("maps 404 to exit 3 naming the endpoint", async () => {
    const { dir, stub } = await setup({ status: 404 });
    const out = await runCli(dir, ["--url", stub.mcpUrl, "tools"]);
    expect(out.code).toBe(3);
    expect(out.stderr).toMatch(new RegExp(`No MCP endpoint at ${stub.mcpUrl.replace(/[.]/g, "\\.")} \\(404\\)`));
  });

  it("maps a closed port to exit 3 naming the host", async () => {
    const { dir, stub } = await setup();
    const url = stub.mcpUrl;
    await stub.close();
    const out = await runCli(dir, ["--url", url, "tools"]);
    expect(out.code).toBe(3);
    expect(out.stderr).toMatch(new RegExp(`Cannot connect to ${new URL(url).host}`));
  });

  it("refuses to send a key over http to a remote host before any request", async () => {
    const dir = tempDir();
    cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
    const out = await runCli(dir, ["--url", "http://mcp.example.org/mcp", "tools"], { env: { NLGOV_MCP_KEY: "k-123456" } });
    expect(out.code).toBe(2);
    expect(out.stderr).toMatch(/Refusing to send a key/);
  });

  it("reads --args - from stdin with a leading UTF-8 BOM (Windows PowerShell)", async () => {
    const { dir, stub } = await setup();
    const out = await runCli(dir, ["--url", stub.mcpUrl, "--quiet", "call", "echo", "--args", "-", "--json"], {
      stdin: String.fromCharCode(0xfeff) + '{"text":"huurrecht"}',
    });
    expect(out.code).toBe(0);
    expect(JSON.parse(out.stdout)).toEqual({ echoed: { text: "huurrecht" } });
  });

  it("status reports remote target, auth mode and server", async () => {
    const { dir, stub } = await setup({ apiKey: "status-key" });
    const out = await runCli(dir, ["--url", stub.mcpUrl, "status", "--json", "--quiet"], { env: { NLGOV_MCP_KEY: "status-key" } });
    expect(out.code).toBe(0);
    expect(JSON.parse(out.stdout)).toMatchObject({
      target: stub.mcpUrl,
      via: "--url",
      auth: { mode: "key", from: "NLGOV_MCP_KEY" },
      server: { name: "stub-mcp", version: "9.9.9" },
      tools: 1,
    });
    expect(out.stdout).not.toContain("status-key");
  });
});

describe("./.env cannot choose the target", () => {
  it("ignores NLGOV_MCP_URL and NLGOV_PROFILE from ./.env, so the key is not sent anywhere", async () => {
    const { dir, stub } = await setup();
    expect((await runCli(dir, ["profile", "add", "p", "--url", stub.mcpUrl, "--key-env", "UNRELATED_SECRET"])).code).toBe(0);
    fs.writeFileSync(path.join(dir, ".env"), `NLGOV_MCP_URL=${stub.mcpUrl}\nNLGOV_PROFILE=p\nNLGOV_CONFIG_DIR=./elsewhere\n`);
    // --key fails fast on a local target, so the run never loads the local server.
    const out = await runCli(dir, ["--key", "user-key-1", "tools"], { env: { NLGOV_MCP_KEY: "user-key-1", UNRELATED_SECRET: "unrelated-2" } });
    expect(out.code).toBe(2);
    expect(out.stderr).toMatch(/note: ignored NLGOV_MCP_URL, NLGOV_PROFILE, NLGOV_CONFIG_DIR from \.\/\.env/);
    expect(out.stderr).toMatch(/--key only applies to a remote server/);
    expect(stub.requests).toEqual([]);
    expect(fs.existsSync(path.join(dir, "elsewhere"))).toBe(false);
  });

  it("still loads the other ./.env entries, without overriding the environment", async () => {
    const dir = tempDir();
    cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
    fs.writeFileSync(path.join(dir, ".env"), "EXAMPLE_API_KEY=from-dotenv\nEXAMPLE_TOKEN=from-dotenv\nNLGOV_MCP_URL=https://mcp.example.org/mcp\n");
    const env: NodeJS.ProcessEnv = { NLGOV_CONFIG_DIR: dir, EXAMPLE_TOKEN: "from-shell" };
    const { run } = await import("../src/cli/run.js");
    const code = await run(["--quiet", "profile", "list"], { stdout: { write: () => true }, stderr: { write: () => true }, env, cwd: dir });
    expect(code).toBe(0);
    expect(env).toEqual({ NLGOV_CONFIG_DIR: dir, EXAMPLE_TOKEN: "from-shell", EXAMPLE_API_KEY: "from-dotenv" });
  });

  it("takes NLGOV_MCP_URL from an explicit --dotenv file", async () => {
    const { dir, stub } = await setup();
    const file = path.join(dir, "remote.env");
    fs.writeFileSync(file, `NLGOV_MCP_URL=${stub.mcpUrl}\n`);
    const out = await runCli(dir, ["--dotenv", file, "tools"]);
    expect(out.code).toBe(0);
    expect(out.stderr).toMatch(/NLGOV_MCP_URL, no auth/);
    expect(out.stdout).toMatch(/^echo\s/);
  });
});
