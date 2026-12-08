import { describe, expect, it } from "vitest";
import { CliError, EXIT } from "../src/cli/errors.js";
import type { Profile } from "../src/cli/store.js";
import { assertSecureTransport, provenanceLine, resolveTarget, type Target } from "../src/cli/target.js";

function storeWith(profiles: Record<string, Profile>) {
  return { getProfile: (name: string) => profiles[name] };
}

const profiles = storeWith({
  team: { url: "https://mcp.example.org/api/mcp", auth: "oauth" },
  keyed: { url: "https://mcp.example.org/api/mcp", auth: "key", keyEnv: "TEAM_KEY" },
  open: { url: "http://mcp.example.org/mcp", auth: "none" },
  dflt: { url: "https://other.example.org/mcp", auth: "key" },
});

function remote(target: Target) {
  if (target.kind !== "remote") throw new Error("expected a remote target");
  return target;
}

function usage(fn: () => unknown): CliError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(CliError);
    expect((error as CliError).exitCode).toBe(EXIT.usage);
    return error as CliError;
  }
  throw new Error("expected a usage error");
}

describe("target resolution", () => {
  it("is local without --url, --profile, NLGOV_MCP_URL or NLGOV_PROFILE", () => {
    expect(resolveTarget({}, {}, profiles)).toEqual({ kind: "local" });
  });

  it("stays local whatever else is set, including a key", () => {
    const env = { NLGOV_MCP_KEY: "secret-key", NLGOV_CONFIG_DIR: "/tmp/x", DSO_API_KEY: "k" };
    expect(resolveTarget({}, env, profiles)).toEqual({ kind: "local" });
  });

  it("treats empty variables as unset", () => {
    expect(resolveTarget({}, { NLGOV_MCP_URL: "", NLGOV_PROFILE: "" }, profiles)).toEqual({ kind: "local" });
  });

  it("refuses --url together with --profile", () => {
    expect(usage(() => resolveTarget({ url: "https://a.example.org/mcp", profile: "team" }, {}, profiles)).message).toMatch(/not both/);
  });

  it("puts --url first, with NLGOV_MCP_KEY as its key", () => {
    const env = { NLGOV_MCP_URL: "https://env.example.org/mcp", NLGOV_PROFILE: "team", NLGOV_MCP_KEY: "env-key" };
    const t = remote(resolveTarget({ url: "https://flag.example.org/mcp" }, env, profiles));
    expect(t.url.href).toBe("https://flag.example.org/mcp");
    expect(t.via).toBe("url-flag");
    expect(t.auth).toEqual({ mode: "key", key: "env-key", source: "NLGOV_MCP_KEY" });
  });

  it("lets --key win over NLGOV_MCP_KEY", () => {
    const t = remote(resolveTarget({ url: "https://flag.example.org/mcp", key: "flag-key" }, { NLGOV_MCP_KEY: "env-key" }, profiles));
    expect(t.auth).toEqual({ mode: "key", key: "flag-key", source: "--key" });
  });

  it("uses no auth for --url without a key", () => {
    expect(remote(resolveTarget({ url: "https://flag.example.org/mcp" }, {}, profiles)).auth).toEqual({ mode: "none" });
  });

  it("puts --profile before NLGOV_MCP_URL and NLGOV_PROFILE", () => {
    const env = { NLGOV_MCP_URL: "https://env.example.org/mcp", NLGOV_PROFILE: "open" };
    const t = remote(resolveTarget({ profile: "team" }, env, profiles));
    expect(t.via).toBe("profile");
    expect(t.profile).toBe("team");
    expect(t.auth).toEqual({ mode: "oauth" });
  });

  it("puts NLGOV_MCP_URL before NLGOV_PROFILE", () => {
    const env = { NLGOV_MCP_URL: "https://env.example.org/mcp", NLGOV_PROFILE: "team" };
    const t = remote(resolveTarget({}, env, profiles));
    expect(t.via).toBe("env-url");
    expect(t.url.host).toBe("env.example.org");
  });

  it("falls back to NLGOV_PROFILE", () => {
    const t = remote(resolveTarget({}, { NLGOV_PROFILE: "team" }, profiles));
    expect(t.profile).toBe("team");
  });

  it("matches profile names in any case, as their lower-case form", () => {
    expect(remote(resolveTarget({ profile: "TEAM" }, {}, profiles)).profile).toBe("team");
    expect(remote(resolveTarget({}, { NLGOV_PROFILE: "Team" }, profiles)).profile).toBe("team");
  });

  it("reads a profile's key from its keyEnv, or NLGOV_MCP_KEY when none is named", () => {
    expect(remote(resolveTarget({ profile: "keyed" }, { TEAM_KEY: "k1" }, profiles)).auth).toEqual({ mode: "key", key: "k1", source: "TEAM_KEY" });
    expect(remote(resolveTarget({ profile: "dflt" }, { NLGOV_MCP_KEY: "k2" }, profiles)).auth).toMatchObject({ key: "k2" });
    expect(usage(() => resolveTarget({ profile: "keyed" }, {}, profiles)).message).toMatch(/TEAM_KEY, which is not set/);
  });

  it("names a missing profile", () => {
    expect(usage(() => resolveTarget({ profile: "nope" }, {}, profiles)).message).toMatch(/No profile named nope/);
    expect(usage(() => resolveTarget({}, { NLGOV_PROFILE: "nope" }, profiles)).message).toMatch(/NLGOV_PROFILE/);
  });

  it("rejects --key when the target is local, and --key on an OAuth profile", () => {
    usage(() => resolveTarget({ key: "k" }, {}, profiles));
    usage(() => resolveTarget({ profile: "team", key: "k" }, {}, profiles));
  });

  it("rejects non-http URLs and credentials in the URL", () => {
    usage(() => resolveTarget({ url: "ftp://example.org/mcp" }, {}, profiles));
    usage(() => resolveTarget({ url: "https://user:pass@example.org/mcp" }, {}, profiles));
    usage(() => resolveTarget({ url: "not a url" }, {}, profiles));
  });
});

describe("transport security", () => {
  it("allows https with a credential", () => {
    expect(() => assertSecureTransport(new URL("https://mcp.example.org/mcp"), true)).not.toThrow();
  });

  it("allows plain http with a credential only to loopback", () => {
    for (const url of ["http://127.0.0.1:3333/mcp", "http://localhost:3333/mcp", "http://[::1]:3333/mcp"]) {
      expect(() => assertSecureTransport(new URL(url), true)).not.toThrow();
    }
    usage(() => assertSecureTransport(new URL("http://mcp.example.org/mcp"), true));
    usage(() => assertSecureTransport(new URL("http://10.0.0.5:3333/mcp"), true));
  });

  it("allows plain http to any host without a credential", () => {
    expect(() => assertSecureTransport(new URL("http://mcp.example.org/mcp"), false)).not.toThrow();
    // A query string is where a key ends up when put in the URL: https or loopback only.
    usage(() => assertSecureTransport(new URL("http://mcp.example.org/mcp?api_key=k"), false));
    expect(() => assertSecureTransport(new URL("https://mcp.example.org/mcp?api_key=k"), false)).not.toThrow();
    expect(() => assertSecureTransport(new URL("http://127.0.0.1:3333/mcp?x=1"), false)).not.toThrow();
    expect(remote(resolveTarget({ profile: "open" }, {}, profiles)).auth).toEqual({ mode: "none" });
  });

  it("refuses a key from the environment over remote http", () => {
    usage(() => resolveTarget({ url: "http://mcp.example.org/mcp" }, { NLGOV_MCP_KEY: "k" }, profiles));
    usage(() => resolveTarget({}, { NLGOV_MCP_URL: "http://mcp.example.org/mcp", NLGOV_MCP_KEY: "k" }, profiles));
  });

  it("refuses an OAuth or key profile on remote http", () => {
    const insecure = storeWith({ p: { url: "http://mcp.example.org/mcp", auth: "oauth" } });
    usage(() => resolveTarget({ profile: "p" }, {}, insecure));
  });
});

describe("provenance line", () => {
  it("names local and remote targets without secrets or query strings", () => {
    expect(provenanceLine({ kind: "local" }, { name: "nl-gov-mcp", version: "0.1.0" })).toBe("source: local (nl-gov-mcp 0.1.0)");
    const t = remote(resolveTarget({ url: "https://mcp.example.org/api/mcp?token=abc", key: "very-secret" }, {}, profiles));
    const line = provenanceLine(t, { name: "nl-gov-mcp", version: "0.1.0" });
    expect(line).toBe("source: https://mcp.example.org/api/mcp (nl-gov-mcp 0.1.0, key from --key)");
    expect(line).not.toContain("very-secret");
    expect(provenanceLine(remote(resolveTarget({ profile: "team" }, {}, profiles)))).toBe(
      "source: https://mcp.example.org/api/mcp (profile team, oauth)",
    );
  });
});
