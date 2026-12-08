import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CliError } from "../src/cli/errors.js";
import { atomicWriteJson, configDir, Store, validateProfileName } from "../src/cli/store.js";
import { runCli, tempDir } from "./helpers/cli.js";

const dirs: string[] = [];
const fresh = (): string => {
  const dir = tempDir();
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("store", () => {
  it("uses NLGOV_CONFIG_DIR when set", () => {
    expect(configDir({ NLGOV_CONFIG_DIR: "/some/where" })).toBe(path.resolve("/some/where"));
    expect(configDir({ APPDATA: "C:/Users/x/AppData/Roaming", XDG_CONFIG_HOME: "/home/x/.config" })).toMatch(/nl-gov-mcp$/);
  });

  it("writes atomically: the file appears whole and no temp files stay behind", () => {
    const dir = fresh();
    const file = path.join(dir, "sub", "data.json");
    atomicWriteJson(file, { a: 1 });
    atomicWriteJson(file, { a: 2, b: [1, 2] });
    expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual({ a: 2, b: [1, 2] });
    expect(fs.readdirSync(path.dirname(file))).toEqual(["data.json"]);
    if (process.platform !== "win32") {
      expect(fs.statSync(file).mode & 0o777).toBe(0o600);
      expect(fs.statSync(path.dirname(file)).mode & 0o777).toBe(0o700);
    }
  });

  it("validates profile names", () => {
    for (const ok of ["team", "Team_2", "a", "x-y", "a".repeat(40)]) expect(validateProfileName(ok)).toBe(ok.toLowerCase());
    for (const bad of ["", "-team", "_x", "a b", "../x", "a/b", "a".repeat(41), "é"]) {
      expect(() => validateProfileName(bad)).toThrow(CliError);
    }
  });

  it("keeps profiles and auth state apart; logout removes the auth state only", async () => {
    const dir = fresh();
    const store = new Store(dir);
    store.setProfile("team", { url: "https://mcp.example.org/api/mcp", auth: "oauth" });
    store.writeAuth("team", { serverUrl: "https://mcp.example.org/api/mcp", tokens: { access_token: "a", token_type: "Bearer" } });
    expect(fs.existsSync(path.join(dir, "auth", "team.json"))).toBe(true);

    const out = await runCli(dir, ["logout", "--profile", "team"]);
    expect(out.code).toBe(0);
    expect(out.stdout).toMatch(/Signed out of profile team/);
    expect(fs.existsSync(path.join(dir, "auth", "team.json"))).toBe(false);
    expect(store.getProfile("team")).toEqual({ url: "https://mcp.example.org/api/mcp", auth: "oauth" });

    const again = await runCli(dir, ["logout", "--profile", "team"]);
    expect(again.stdout).toMatch(/had no stored sign-in/);
  });

  it("rejects a broken config file with a usage error", () => {
    const dir = fresh();
    fs.writeFileSync(path.join(dir, "config.json"), "{not json");
    expect(() => new Store(dir).readConfig()).toThrow(/not valid JSON/);
  });

  it("reads a config file saved with a UTF-8 BOM", () => {
    const dir = fresh();
    fs.writeFileSync(path.join(dir, "config.json"), String.fromCharCode(0xfeff) + '{"profiles":{"t":{"url":"https://example.org/mcp","auth":"none"}}}');
    expect(new Store(dir).getProfile("t")).toEqual({ url: "https://example.org/mcp", auth: "none" });
  });

  it("treats profile names that differ only by case as one profile with one auth file", () => {
    const dir = fresh();
    const store = new Store(dir);
    store.setProfile("team", { url: "https://a.example.org/mcp", auth: "oauth" });
    store.setProfile("Team", { url: "https://b.example.org/mcp", auth: "oauth" });
    expect(Object.keys(store.readConfig().profiles)).toEqual(["team"]);
    expect(store.getProfile("TEAM")).toEqual({ url: "https://b.example.org/mcp", auth: "oauth" });
    expect(store.authFile("Team")).toBe(store.authFile("team"));

    fs.writeFileSync(
      path.join(dir, "config.json"),
      JSON.stringify({ profiles: { a: { url: "https://a.example.org/mcp", auth: "none" }, A: { url: "https://b.example.org/mcp", auth: "none" } } }),
    );
    expect(() => store.readConfig()).toThrow(/two profiles named a/);
  });

  it("rejects a stored keyEnv that is not a variable name", () => {
    const dir = fresh();
    fs.writeFileSync(
      path.join(dir, "config.json"),
      JSON.stringify({ profiles: { p: { url: "https://example.org/mcp", auth: "key", keyEnv: "NOT A NAME" } } }),
    );
    expect(() => new Store(dir).readConfig()).toThrow(/unexpected shape/);
  });
});

describe("profile commands", () => {
  it("adds, lists and removes profiles", async () => {
    const dir = fresh();
    const add = await runCli(dir, ["profile", "add", "team", "--url", "https://mcp.example.org/api/mcp"]);
    expect(add.code).toBe(0);
    expect(add.stdout).toMatch(/Saved profile team: https:\/\/mcp.example.org\/api\/mcp \(oauth\)/);
    expect(add.stderr).toMatch(/nlgov login --profile team/);

    const addKey = await runCli(dir, ["profile", "add", "svc", "--url", "https://mcp.example.org/api/mcp", "--key-env", "SVC_KEY"]);
    expect(addKey.code).toBe(0);
    expect(new Store(dir).getProfile("svc")).toEqual({ url: "https://mcp.example.org/api/mcp", auth: "key", keyEnv: "SVC_KEY" });

    const list = await runCli(dir, ["profile", "list", "--json"]);
    expect(JSON.parse(list.stdout)).toEqual([
      { name: "team", url: "https://mcp.example.org/api/mcp", auth: "oauth", signed_in: false },
      { name: "svc", url: "https://mcp.example.org/api/mcp", auth: "key", key_env: "SVC_KEY" },
    ]);

    const remove = await runCli(dir, ["profile", "remove", "team"]);
    expect(remove.code).toBe(0);
    expect(new Store(dir).getProfile("team")).toBeUndefined();
    expect((await runCli(dir, ["profile", "remove", "team"])).code).toBe(2);
  });

  it("stores a raw key with a hint, and never prints it", async () => {
    const dir = fresh();
    const out = await runCli(dir, ["profile", "add", "raw", "--url", "https://mcp.example.org/mcp", "--key", "raw-secret-123"]);
    expect(out.code).toBe(0);
    expect(out.stderr).toMatch(/--key-env/);
    const list = await runCli(dir, ["profile", "list"]);
    expect(list.stdout).toMatch(/key stored/);
    expect(list.stdout + list.stderr + out.stdout + out.stderr).not.toContain("raw-secret-123");
  });

  it("refuses a profile that would send credentials over remote http, and bad names", async () => {
    const dir = fresh();
    const bad = await runCli(dir, ["profile", "add", "p", "--url", "http://mcp.example.org/mcp", "--auth", "oauth"]);
    expect(bad.code).toBe(2);
    expect(bad.stderr).toMatch(/Refusing/);
    expect((await runCli(dir, ["profile", "add", "p", "--url", "http://mcp.example.org/mcp", "--auth", "none"])).code).toBe(0);
    expect((await runCli(dir, ["profile", "add", "p", "--url", "http://127.0.0.1:3333/mcp", "--auth", "oauth"])).code).toBe(0);
    expect((await runCli(dir, ["profile", "add", "../evil", "--url", "https://mcp.example.org/mcp"])).code).toBe(2);
    expect((await runCli(dir, ["profile", "add", "p", "--url", "https://mcp.example.org/mcp", "--auth", "magic"])).code).toBe(2);
  });

  it("drops the sign-in when a profile's URL changes", async () => {
    const dir = fresh();
    const store = new Store(dir);
    await runCli(dir, ["profile", "add", "team", "--url", "https://a.example.org/mcp"]);
    store.writeAuth("team", { serverUrl: "https://a.example.org/mcp", tokens: { access_token: "a", token_type: "Bearer" } });
    await runCli(dir, ["profile", "add", "team", "--url", "https://b.example.org/mcp"]);
    expect(store.readAuth("team")).toEqual({});
  });

  it("never prints a URL's query, and refuses one over remote http", async () => {
    const dir = fresh();
    const add = await runCli(dir, ["profile", "add", "q", "--url", "https://mcp.example.org/mcp?api_key=query-secret-1", "--auth", "none"]);
    expect(add.code).toBe(0);
    const list = await runCli(dir, ["profile", "list"]);
    const listJson = await runCli(dir, ["profile", "list", "--json"]);
    expect(JSON.parse(listJson.stdout)[0].url).toBe("https://mcp.example.org/mcp");
    expect(add.stdout + add.stderr + list.stdout + listJson.stdout).not.toContain("query-secret-1");

    const plain = await runCli(dir, ["profile", "add", "q2", "--url", "http://mcp.example.org/mcp?api_key=query-secret-1", "--auth", "none"]);
    expect(plain.code).toBe(2);
    expect(plain.stderr).toMatch(/Refusing to send a URL with a query string/);
    const invalid = await runCli(dir, ["--url", "https//mcp.example.org/mcp?api_key=query-secret-1", "tools"]);
    expect(invalid.code).toBe(2);
    expect(invalid.stderr).not.toContain("query-secret-1");
  });
});
