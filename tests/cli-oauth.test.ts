import fs from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { CliOAuthProvider, NotSignedInError } from "../src/cli/oauth.js";
import { Store } from "../src/cli/store.js";
import { runCli, startOAuthStub, startStub, tempDir } from "./helpers/cli.js";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

function dirFor(): string {
  const dir = tempDir();
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

describe("OAuth provider outside login", () => {
  it("never opens a browser: redirecting, registering or saving a verifier fail with the login hint", () => {
    const provider = new CliOAuthProvider(new Store(dirFor()), "team", "https://mcp.example.org/api/mcp");
    expect(provider.redirectUrl).toBeTruthy();
    expect(() => provider.redirectToAuthorization(new URL("https://auth.example.org/authorize"))).toThrow(NotSignedInError);
    expect(() => provider.saveClientInformation({ client_id: "x" })).toThrow(NotSignedInError);
    expect(() => provider.saveCodeVerifier("v")).toThrow(/nlgov login --profile team/);
  });

  it("ignores state stored for another URL", () => {
    const store = new Store(dirFor());
    store.writeAuth("team", { serverUrl: "https://old.example.org/mcp", tokens: { access_token: "old", token_type: "Bearer" } });
    expect(new CliOAuthProvider(store, "team", "https://mcp.example.org/api/mcp").tokens()).toBeUndefined();
  });

  it("a command on an OAuth profile without a sign-in exits 3 with the hint and sends nothing", async () => {
    const dir = dirFor();
    const stub = await startStub();
    cleanups.push(() => stub.close());
    await runCli(dir, ["profile", "add", "team", "--url", stub.mcpUrl, "--auth", "oauth"]);
    let opened = false;
    const out = await runCli(dir, ["--profile", "team", "tools"], { openBrowser: () => (opened = true) });
    expect(out.code).toBe(3);
    expect(out.stderr).toMatch(/Not signed in \(or the session expired\): run nlgov login --profile team/);
    expect(opened).toBe(false);
    expect(stub.requests).toHaveLength(0);
  });
});

describe("OAuth login against a stub authorization server", () => {
  it("signs in through the loopback redirect, then uses and refreshes the tokens", async () => {
    const dir = dirFor();
    const stub = await startOAuthStub();
    cleanups.push(() => stub.close());
    expect((await runCli(dir, ["profile", "add", "team", "--url", stub.mcpUrl, "--auth", "oauth"])).code).toBe(0);

    // Play the browser: follow /authorize, which redirects to the CLI's loopback callback.
    let browserPage: Promise<string> | undefined;
    const login = await runCli(dir, ["login", "--profile", "team"], {
      openBrowser: (url) => {
        browserPage = fetch(url).then((r) => r.text());
      },
    });
    expect(login.stderr).toMatch(/If it does not open, visit:\n {2}http:\/\/127\.0\.0\.1:\d+\/authorize\?/);
    expect(login.code).toBe(0);
    expect(login.stdout).toBe("Signed in (profile team); 1 tools available.\n");
    expect(await browserPage).toMatch(/Signed in\. You can close this tab\./);
    expect(stub.state.registrations).toBe(1);

    const store = new Store(dir);
    const saved = store.readAuth("team");
    expect(saved.serverUrl).toBe(stub.mcpUrl);
    expect(saved.tokens?.refresh_token).toMatch(/^refresh-/);
    expect(saved.codeVerifier).toBeUndefined();
    const registration = saved.clientInformation as { redirect_uris?: string[]; token_endpoint_auth_method?: string };
    expect(registration.token_endpoint_auth_method).toBe("none");
    expect(registration.redirect_uris?.[0]).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/);

    // Tokens are used without a browser, and never printed.
    const tools = await runCli(dir, ["--profile", "team", "tools"]);
    expect(tools.code).toBe(0);
    expect(tools.stderr).toMatch(/profile team, oauth/);
    const accessToken = saved.tokens?.access_token as string;
    expect(tools.stdout + tools.stderr + login.stdout + login.stderr).not.toContain(accessToken);

    // Expire the access token on the server: the SDK refreshes and the rotated tokens are saved.
    stub.state.accessTokens.clear();
    const refreshed = await runCli(dir, ["--profile", "team", "call", "echo", "--text", "x", "--json", "--quiet"]);
    expect(refreshed.code).toBe(0);
    expect(JSON.parse(refreshed.stdout)).toEqual({ echoed: { text: "x" } });
    const rotated = store.readAuth("team");
    expect(rotated.tokens?.refresh_token).not.toBe(saved.tokens?.refresh_token);
    expect(stub.state.refreshTokens.has(rotated.tokens?.refresh_token as string)).toBe(true);

    const status = await runCli(dir, ["--profile", "team", "status", "--json", "--quiet"]);
    expect(JSON.parse(status.stdout).auth).toMatchObject({ mode: "oauth", signed_in: true, refresh_token_stored: true, access_token_expired: false });
    expect(status.stdout).not.toContain(rotated.tokens?.access_token as string);

    // A dead session (refresh token revoked) asks for login instead of opening a browser.
    stub.state.accessTokens.clear();
    stub.state.refreshTokens.clear();
    let opened = false;
    const expired = await runCli(dir, ["--profile", "team", "tools"], { openBrowser: () => (opened = true) });
    expect(expired.code).toBe(3);
    expect(expired.stderr).toMatch(/run nlgov login --profile team/);
    expect(opened).toBe(false);

    const logout = await runCli(dir, ["logout", "--profile", "team"]);
    expect(logout.code).toBe(0);
    expect(store.readAuth("team")).toEqual({});
  }, 30_000);

  it("reports an error the authorization server sends back", async () => {
    const dir = dirFor();
    const stub = await startOAuthStub();
    cleanups.push(() => stub.close());
    await runCli(dir, ["profile", "add", "team", "--url", stub.mcpUrl, "--auth", "oauth"]);
    let page: Promise<string> | undefined;
    const out = await runCli(dir, ["login"], {
      openBrowser: (url) => {
        const u = new URL(url);
        const callback = new URL(u.searchParams.get("redirect_uri") as string);
        callback.searchParams.set("error", "access_denied");
        callback.searchParams.set("state", u.searchParams.get("state") as string);
        page = fetch(callback).then((r) => r.text());
      },
    });
    expect(out.code).toBe(3);
    expect(out.stderr).toMatch(/Sign-in failed: access_denied/);
    expect(await page).toMatch(/Sign-in failed/);
  }, 30_000);

  it("ignores a callback with the wrong state and times out", async () => {
    const dir = dirFor();
    const stub = await startOAuthStub();
    cleanups.push(() => stub.close());
    await runCli(dir, ["profile", "add", "team", "--url", stub.mcpUrl, "--auth", "oauth"]);
    let status: Promise<number> | undefined;
    const out = await runCli(dir, ["login", "--profile", "team"], {
      loginTimeoutMs: 500,
      openBrowser: (url) => {
        const callback = new URL(new URL(url).searchParams.get("redirect_uri") as string);
        callback.searchParams.set("code", "forged");
        callback.searchParams.set("state", "not-the-state");
        status = fetch(callback).then((r) => r.status);
      },
    });
    expect(await status).toBe(400);
    expect(out.code).toBe(3);
    expect(out.stderr).toMatch(/Sign-in timed out/);
    expect(new Store(dir).readAuth("team").tokens).toBeUndefined();
  }, 30_000);
});
