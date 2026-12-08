import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { auth, type OAuthClientProvider, type OAuthDiscoveryState } from "@modelcontextprotocol/sdk/client/auth.js";
import type { OAuthClientInformationMixed, OAuthClientMetadata, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";
import type { FetchLike } from "@modelcontextprotocol/sdk/shared/transport.js";
import { CliError, connectionError, EXIT } from "./errors.js";
import type { AuthState, Store } from "./store.js";
import { isSecureForCredentials } from "./target.js";

export const CLIENT_NAME = "NL-GOV-MCP CLI";
export const DEFAULT_LOGIN_TIMEOUT_MS = 5 * 60_000;

/**
 * Placeholder redirect URI outside `nlgov login`. The SDK treats a provider
 * without redirectUrl as a client_credentials client, so it must be set; the
 * authorization server ignores the port of loopback URIs, and a refresh does not
 * send it at all.
 */
const PLACEHOLDER_REDIRECT = "http://127.0.0.1/callback";

/** Thrown when a command would need the browser; only `nlgov login` may open it. */
export class NotSignedInError extends CliError {
  constructor(profile: string) {
    super(EXIT.connection, `Not signed in (or the session expired): run nlgov login --profile ${profile}`);
    this.name = "NotSignedInError";
  }
}

export function clientMetadata(redirectUrl: string): OAuthClientMetadata {
  return {
    client_name: CLIENT_NAME,
    redirect_uris: [redirectUrl],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  };
}

export interface InteractiveOptions {
  redirectUrl: string;
  /** Called with the authorization URL; prints it and opens the browser. */
  onRedirect: (url: URL) => void;
}

/**
 * OAuthClientProvider backed by the profile's auth file. Tokens are read from disk
 * on every call and written at once on save, so a refresh token rotated by another
 * nlgov process is picked up instead of reused.
 */
export class CliOAuthProvider implements OAuthClientProvider {
  private discovery: OAuthDiscoveryState | undefined;
  private expectedState: string | undefined;
  /** Refresh token last handed to the SDK, to tell our own stale tokens from a parallel rotation. */
  private handedRefreshToken: string | undefined;

  constructor(
    private readonly store: Store,
    readonly profile: string,
    readonly serverUrl: string,
    private readonly interactive?: InteractiveOptions,
  ) {}

  /** The state value sent with the last authorization request. */
  get pendingState(): string | undefined {
    return this.expectedState;
  }

  private load(): AuthState {
    const state = this.store.readAuth(this.profile);
    // State saved for another URL (the profile was edited) is never used.
    return state.serverUrl === this.serverUrl ? state : {};
  }

  private save(change: (state: AuthState) => AuthState): void {
    this.store.updateAuth(this.profile, (current) => {
      const base = current.serverUrl === this.serverUrl ? current : {};
      return { ...change(base), serverUrl: this.serverUrl };
    });
  }

  get redirectUrl(): string {
    return this.interactive?.redirectUrl ?? PLACEHOLDER_REDIRECT;
  }

  get clientMetadata(): OAuthClientMetadata {
    return clientMetadata(this.redirectUrl);
  }

  state(): string {
    this.expectedState = randomBytes(24).toString("base64url");
    return this.expectedState;
  }

  clientInformation(): OAuthClientInformationMixed | undefined {
    return this.load().clientInformation;
  }

  saveClientInformation(clientInformation: OAuthClientInformationMixed): void {
    // Registering happens during login only; elsewhere it would lead to a browser.
    if (!this.interactive) throw new NotSignedInError(this.profile);
    this.save((state) => ({ ...state, clientInformation }));
  }

  tokens(): OAuthTokens | undefined {
    // login always starts a fresh sign-in, even when old tokens exist.
    if (this.interactive) return undefined;
    const tokens = this.load().tokens;
    this.handedRefreshToken = tokens?.refresh_token;
    return tokens;
  }

  saveTokens(tokens: OAuthTokens): void {
    this.save((state) => ({ ...state, tokens, tokensSavedAt: Date.now(), codeVerifier: undefined }));
  }

  redirectToAuthorization(authorizationUrl: URL): void {
    if (!this.interactive) throw new NotSignedInError(this.profile);
    if (!isSecureForCredentials(authorizationUrl)) {
      throw connectionError(`The authorization server's sign-in page is not https: ${authorizationUrl.origin}`);
    }
    this.interactive.onRedirect(authorizationUrl);
  }

  saveCodeVerifier(codeVerifier: string): void {
    if (!this.interactive) throw new NotSignedInError(this.profile);
    this.save((state) => ({ ...state, codeVerifier }));
  }

  codeVerifier(): string {
    const verifier = this.load().codeVerifier;
    if (!verifier) throw connectionError("No sign-in in progress (code verifier missing): run nlgov login again.");
    return verifier;
  }

  invalidateCredentials(scope: "all" | "client" | "tokens" | "verifier" | "discovery"): void {
    if (scope === "discovery" || scope === "all") this.discovery = undefined;
    if (scope === "discovery") return;
    if (scope === "tokens" && !this.interactive) {
      // Another nlgov process may have rotated the tokens meanwhile; keep those.
      const onDisk = this.load().tokens?.refresh_token;
      if (onDisk && onDisk !== this.handedRefreshToken) return;
    }
    if (scope === "all") {
      this.store.deleteAuth(this.profile);
      return;
    }
    this.save((state) => {
      const next = { ...state };
      if (scope === "client") delete next.clientInformation;
      if (scope === "tokens") {
        delete next.tokens;
        delete next.tokensSavedAt;
      }
      if (scope === "verifier") delete next.codeVerifier;
      return next;
    });
  }

  // Discovery is cached for this process only, so a changed server is found again next run.
  saveDiscoveryState(state: OAuthDiscoveryState): void {
    this.discovery = state;
  }

  discoveryState(): OAuthDiscoveryState | undefined {
    return this.discovery;
  }
}

/** Open a URL in the default browser without a shell; failures are ignored (the URL is printed too). */
export function openBrowser(url: string): void {
  const [command, args] =
    process.platform === "win32"
      ? ["rundll32", ["url.dll,FileProtocolHandler", url]]
      : process.platform === "darwin"
        ? ["open", [url]]
        : ["xdg-open", [url]];
  try {
    const child = spawn(command as string, args as string[], { detached: true, stdio: "ignore" });
    child.on("error", () => undefined);
    child.unref();
  } catch {
    /* the URL is printed as well */
  }
}

interface CallbackResult {
  code: string;
}

function htmlPage(message: string): string {
  const safe = message.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  return `<!doctype html><html><head><meta charset="utf-8"><title>${CLIENT_NAME}</title></head><body style="font-family:system-ui,sans-serif;margin:3rem"><p>${safe}</p></body></html>`;
}

/**
 * One-shot HTTP server on 127.0.0.1 with a random port for the OAuth redirect.
 * It answers the browser with a plain page and settles once on the first
 * /callback, with the code when the state matches.
 */
async function startCallbackServer(expectedState: () => string | undefined): Promise<{
  port: number;
  result: Promise<CallbackResult>;
  close: () => void;
}> {
  let settle!: { resolve: (r: CallbackResult) => void; reject: (e: Error) => void };
  const result = new Promise<CallbackResult>((resolve, reject) => {
    settle = { resolve, reject };
  });
  result.catch(() => undefined);
  let done = false;

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.method !== "GET" || url.pathname !== "/callback") {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }).end("Not found");
      return;
    }
    const reply = (status: number, message: string): void => {
      res.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }).end(htmlPage(message));
    };
    if (done) {
      reply(400, "This sign-in has already been handled. You can close this tab.");
      return;
    }
    const error = url.searchParams.get("error");
    const state = url.searchParams.get("state");
    const code = url.searchParams.get("code");
    const expected = expectedState();
    if (!expected || state !== expected) {
      // A request without our state is not the answer to our sign-in; keep waiting.
      reply(400, "Sign-in failed: the response does not belong to this sign-in (state mismatch).");
      return;
    }
    done = true;
    if (error) {
      const description = url.searchParams.get("error_description");
      const text = `Sign-in failed: ${error}${description ? ` (${description.slice(0, 200)})` : ""}`;
      reply(400, `${text}. You can close this tab.`);
      settle.reject(connectionError(text));
      return;
    }
    if (!code) {
      reply(400, "Sign-in failed: no authorization code was returned.");
      settle.reject(connectionError("Sign-in failed: no authorization code was returned."));
      return;
    }
    reply(200, "Signed in. You can close this tab.");
    settle.resolve({ code });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  return {
    port,
    result,
    close: () => {
      server.close();
      server.closeAllConnections?.();
    },
  };
}

export interface LoginOptions {
  store: Store;
  profile: string;
  serverUrl: string;
  fetchFn: FetchLike;
  /** Prints the URL to stderr and tries to open the browser. */
  onAuthorizationUrl: (url: URL) => void;
  timeoutMs?: number;
}

/**
 * Browser sign-in with PKCE and a loopback redirect. Ends with tokens saved for the
 * profile, or throws a CliError.
 */
export async function login(options: LoginOptions): Promise<void> {
  const { store, profile, serverUrl, fetchFn } = options;
  let provider: CliOAuthProvider | undefined;
  const callback = await startCallbackServer(() => provider?.pendingState);
  let timer: NodeJS.Timeout | undefined;
  try {
    const redirectUrl = `http://127.0.0.1:${callback.port}/callback`;
    provider = new CliOAuthProvider(store, profile, serverUrl, {
      redirectUrl,
      onRedirect: options.onAuthorizationUrl,
    });
    const first = await auth(provider, { serverUrl, fetchFn });
    if (first === "AUTHORIZED") return;

    const timeoutMs = options.timeoutMs ?? DEFAULT_LOGIN_TIMEOUT_MS;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(connectionError(`Sign-in timed out after ${Math.round(timeoutMs / 1000)} s.`)),
        timeoutMs,
      );
    });
    const { code } = await Promise.race([callback.result, timeout]);
    const second = await auth(provider, { serverUrl, authorizationCode: code, fetchFn });
    if (second !== "AUTHORIZED") throw connectionError("Sign-in did not complete: the server asked to sign in again.");
  } finally {
    if (timer) clearTimeout(timer);
    callback.close();
  }
}

/** Expiry of the stored access token, when the server said how long it lasts. */
export function tokenExpiry(state: AuthState): Date | undefined {
  const expiresIn = state.tokens?.expires_in;
  if (!state.tokensSavedAt || typeof expiresIn !== "number") return undefined;
  return new Date(state.tokensSavedAt + expiresIn * 1000);
}
