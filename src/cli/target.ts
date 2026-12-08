import { usageError } from "./errors.js";
import type { Profile, Store } from "./store.js";
import { validateProfileName } from "./store.js";

/** How the CLI authenticates to a remote server. Keys are carried here but never printed. */
export type RemoteAuth =
  | { mode: "none" }
  | { mode: "key"; key: string; /** Where the key came from, for messages (never the key itself). */ source: string }
  | { mode: "oauth" };

export type Target =
  | { kind: "local" }
  | {
      kind: "remote";
      url: URL;
      auth: RemoteAuth;
      /** Which rule chose the target: --url, a profile (flag or NLGOV_PROFILE) or NLGOV_MCP_URL. */
      via: "url-flag" | "profile" | "env-url";
      profile?: string;
    };

export interface TargetOptions {
  url?: string;
  profile?: string;
  key?: string;
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

export function isLoopbackHost(hostname: string): boolean {
  return LOOPBACK_HOSTS.has(hostname.toLowerCase());
}

/** Parse a server URL; only http(s) without user:password, which would otherwise be sent. */
export function parseServerUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    // Not echoed: a mistyped URL may still hold a key in its query.
    throw usageError("Not a valid URL; give the full address, e.g. https://example.org/api/mcp.");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw usageError(`Only http and https URLs are supported, not ${url.protocol}`);
  }
  if (url.username || url.password) {
    throw usageError("Do not put credentials in the URL; use --key, NLGOV_MCP_KEY or a profile.");
  }
  return url;
}

/**
 * The transport-security rule: a key or token is only sent over https, or over
 * plain http to this machine (127.0.0.1, localhost, [::1]).
 */
export function isSecureForCredentials(url: URL): boolean {
  if (url.protocol === "https:") return true;
  return url.protocol === "http:" && isLoopbackHost(url.hostname);
}

/** A query string is treated as a credential too: it is where keys end up when put in a URL. */
export function assertSecureTransport(url: URL, carriesCredential: boolean): void {
  const queryCredential = url.search !== "";
  if ((!carriesCredential && !queryCredential) || isSecureForCredentials(url)) return;
  throw usageError(
    `Refusing to send ${carriesCredential ? "a key or sign-in token" : "a URL with a query string"} over plain http to ${url.host}: ` +
      "use https, or http only to 127.0.0.1, localhost or [::1].",
  );
}

const nonEmpty = (value: string | undefined): string | undefined => (value && value.length > 0 ? value : undefined);

function remoteFromUrl(url: string, key: string | undefined, keySource: string, via: "url-flag" | "env-url"): Target {
  const parsed = parseServerUrl(url);
  const auth: RemoteAuth = key ? { mode: "key", key, source: keySource } : { mode: "none" };
  assertSecureTransport(parsed, auth.mode !== "none");
  return { kind: "remote", url: parsed, auth, via };
}

function remoteFromProfile(name: string, profile: Profile, flagKey: string | undefined, env: NodeJS.ProcessEnv): Target {
  const url = parseServerUrl(profile.url);
  let auth: RemoteAuth;
  if (flagKey && profile.auth !== "oauth") {
    auth = { mode: "key", key: flagKey, source: "--key" };
  } else if (profile.auth === "key") {
    const keyEnv = profile.keyEnv ?? (profile.key ? undefined : "NLGOV_MCP_KEY");
    const key = keyEnv ? nonEmpty(env[keyEnv]) : profile.key;
    if (!key) {
      throw usageError(`Profile ${name} takes its key from ${keyEnv}, which is not set.`);
    }
    auth = { mode: "key", key, source: keyEnv ?? `profile ${name}` };
  } else if (profile.auth === "oauth") {
    if (flagKey) throw usageError(`Profile ${name} signs in with OAuth; --key does not apply to it.`);
    auth = { mode: "oauth" };
  } else {
    auth = { mode: "none" };
  }
  assertSecureTransport(url, auth.mode !== "none");
  return { kind: "remote", url, auth, via: "profile", profile: name };
}

/**
 * Pick the server, first match wins: --url, --profile, NLGOV_MCP_URL, NLGOV_PROFILE,
 * else local. Nothing goes remote unless one of the first four says so.
 */
export function resolveTarget(
  options: TargetOptions,
  env: NodeJS.ProcessEnv,
  store: Pick<Store, "getProfile">,
): Target {
  const flagUrl = nonEmpty(options.url);
  const flagProfile = nonEmpty(options.profile);
  const flagKey = nonEmpty(options.key);
  if (flagUrl && flagProfile) throw usageError("Use --url or --profile, not both.");

  if (flagUrl) {
    return remoteFromUrl(flagUrl, flagKey ?? nonEmpty(env.NLGOV_MCP_KEY), flagKey ? "--key" : "NLGOV_MCP_KEY", "url-flag");
  }

  const profileFrom = (raw: string, origin: string): Target => {
    const name = validateProfileName(raw);
    const profile = store.getProfile(name);
    if (!profile) {
      throw usageError(`No profile named ${name} (${origin}). Add it with: nlgov profile add ${name} --url <url>`);
    }
    return remoteFromProfile(name, profile, flagKey, env);
  };

  if (flagProfile) return profileFrom(flagProfile, "--profile");

  const envUrl = nonEmpty(env.NLGOV_MCP_URL);
  if (envUrl) {
    return remoteFromUrl(envUrl, flagKey ?? nonEmpty(env.NLGOV_MCP_KEY), flagKey ? "--key" : "NLGOV_MCP_KEY", "env-url");
  }

  const envProfile = nonEmpty(env.NLGOV_PROFILE);
  if (envProfile) return profileFrom(envProfile, "NLGOV_PROFILE");

  if (flagKey) throw usageError("--key only applies to a remote server: add --url or --profile.");
  return { kind: "local" };
}

/** URL as shown to the user: no query or fragment, which could carry secrets. */
export function displayUrl(url: URL): string {
  return `${url.origin}${url.pathname}`;
}

/**
 * The provenance line, e.g. "source: local (nl-gov-mcp 0.1.0)" or
 * "source: https://host/api/mcp (nl-gov-mcp 0.1.0, profile team, oauth)".
 */
export function provenanceLine(target: Target, server?: { name: string; version: string }): string {
  const serverLabel = server ? `${server.name} ${server.version}` : undefined;
  if (target.kind === "local") return `source: local (${serverLabel ?? "in-process"})`;
  const parts: string[] = [];
  if (serverLabel) parts.push(serverLabel);
  if (target.via === "profile") parts.push(`profile ${target.profile}`);
  else if (target.via === "env-url") parts.push("NLGOV_MCP_URL");
  parts.push(target.auth.mode === "key" ? `key from ${target.auth.source}` : target.auth.mode === "oauth" ? "oauth" : "no auth");
  return `source: ${displayUrl(target.url)} (${parts.join(", ")})`;
}
