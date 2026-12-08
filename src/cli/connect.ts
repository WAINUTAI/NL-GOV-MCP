import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { UnauthorizedError } from "@modelcontextprotocol/sdk/client/auth.js";
import { StreamableHTTPClientTransport, StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { FetchLike } from "@modelcontextprotocol/sdk/shared/transport.js";
import { ErrorCode, McpError, type Tool } from "@modelcontextprotocol/sdk/types.js";
import { CliError, connectionError, redact } from "./errors.js";
import { CliOAuthProvider, NotSignedInError } from "./oauth.js";
import type { Store } from "./store.js";
import { assertSecureTransport, displayUrl, type Target } from "./target.js";

export interface Connection {
  client: Client;
  server: { name: string; version: string };
  close: () => Promise<void>;
}

export interface ConnectOptions {
  timeoutMs: number;
  store: Store;
  clientVersion: string;
  /** Replaces global fetch for remote targets (tests). */
  fetchFn?: FetchLike;
}

/**
 * fetch for remote targets. With a credential, every request (MCP and OAuth
 * discovery, registration, token) must pass the transport-security rule, and
 * redirects are refused so a key or token cannot follow one to another host.
 */
export function guardedFetch(base: FetchLike, withCredentials: boolean): FetchLike {
  return async (input, init) => {
    if (!withCredentials) return base(input, init);
    assertSecureTransport(new URL(String(input)), true);
    return base(input, { ...init, redirect: "error" });
  };
}

/** Collect the tool list across pages. */
export async function listAllTools(client: Client, timeoutMs: number): Promise<Tool[]> {
  const tools: Tool[] = [];
  let cursor: string | undefined;
  do {
    const page = await client.listTools(cursor ? { cursor } : undefined, { timeout: timeoutMs });
    tools.push(...page.tools);
    cursor = page.nextCursor;
  } while (cursor);
  return tools;
}

async function connectLocal(options: ConnectOptions): Promise<Connection> {
  // pino reads LOG_LEVEL when the server modules load, so set it before importing them.
  process.env.LOG_LEVEL ??= "warn";
  const { createServer } = await import("../server.js");
  const server = createServer();
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "nlgov", version: options.clientVersion });
  await client.connect(clientTransport, { timeout: options.timeoutMs });
  return {
    client,
    server: serverInfo(client),
    close: async () => {
      await client.close().catch(() => undefined);
      await server.close().catch(() => undefined);
    },
  };
}

function serverInfo(client: Client): { name: string; version: string } {
  const info = client.getServerVersion();
  return { name: info?.name ?? "unknown", version: info?.version ?? "?" };
}

async function connectRemote(target: Extract<Target, { kind: "remote" }>, options: ConnectOptions): Promise<Connection> {
  const withCredentials = target.auth.mode !== "none";
  const fetchFn = guardedFetch(options.fetchFn ?? fetch, withCredentials);
  let authProvider: CliOAuthProvider | undefined;
  if (target.auth.mode === "oauth") {
    const profile = target.profile as string;
    authProvider = new CliOAuthProvider(options.store, profile, target.url.href);
    // Without stored tokens the SDK would register and head for the browser; say so up front instead.
    if (!authProvider.tokens()) throw new NotSignedInError(profile);
  }
  const transport = new StreamableHTTPClientTransport(target.url, {
    fetch: fetchFn,
    authProvider,
    requestInit: target.auth.mode === "key" ? { headers: { "x-api-key": target.auth.key } } : undefined,
  });
  const client = new Client({ name: "nlgov", version: options.clientVersion });
  // Errors of the optional GET stream arrive here; the request that failed reports its own.
  client.onerror = () => undefined;
  await client.connect(transport, { timeout: options.timeoutMs });
  return {
    client,
    server: serverInfo(client),
    close: async () => {
      // End a stateful server's session; stateless servers answer 405, which is fine.
      if (transport.sessionId) await transport.terminateSession().catch(() => undefined);
      await client.close().catch(() => undefined);
    },
  };
}

export async function connect(target: Target, options: ConnectOptions): Promise<Connection> {
  return target.kind === "local" ? connectLocal(options) : connectRemote(target, options);
}

function causeOf(error: unknown): { code?: string; message?: string } | undefined {
  const cause = (error as { cause?: unknown })?.cause;
  if (!cause || typeof cause !== "object") return undefined;
  const nested = (cause as { cause?: unknown }).cause;
  const c = cause as { code?: string; message?: string };
  if (!c.code && nested && typeof nested === "object") return nested as { code?: string; message?: string };
  return c;
}

function authHint(target: Target): string {
  if (target.kind === "remote" && target.auth.mode === "key") {
    return `The server refused the key from ${target.auth.source} (401): check the key.`;
  }
  return (
    "The server needs a key or sign-in (401): set NLGOV_MCP_KEY or pass --key, " +
    "or add an OAuth profile (nlgov profile add <name> --url <url> --auth oauth) and run nlgov login --profile <name>."
  );
}

/**
 * Turn a connection, auth or server failure into a CliError (exit 3) with a message
 * that names the host and the next step. Keys and tokens are redacted.
 */
export function describeFailure(error: unknown, target: Target, timeoutMs: number, secrets: Array<string | undefined>): CliError {
  if (error instanceof CliError) return error;
  const host = target.kind === "remote" ? target.url.host : "the local server";
  const where = target.kind === "remote" ? displayUrl(target.url) : "local";
  const say = (message: string): CliError => connectionError(redact(message, secrets));

  if (error instanceof UnauthorizedError) {
    if (target.kind === "remote" && target.auth.mode === "oauth") return new NotSignedInError(target.profile as string);
    return say(authHint(target));
  }
  if (error instanceof StreamableHTTPError) {
    const code = error.code ?? 0;
    if (code === 401) {
      if (target.kind === "remote" && target.auth.mode === "oauth") return new NotSignedInError(target.profile as string);
      return say(authHint(target));
    }
    if (code === 403) return say(`Access denied by ${host} (403).`);
    if (code === 404) return say(`No MCP endpoint at ${where} (404): check the URL, or the endpoint is switched off.`);
    if (code === 405) return say(`${where} does not accept MCP requests (405): is this a Streamable HTTP endpoint?`);
    if (code === 429) return say(`${host} is rate limiting (429): try again later.`);
    if (code === -1) return say(`${where} did not answer as an MCP server (${error.message.slice(0, 160)}).`);
    return say(`${host} answered with HTTP ${code}: ${error.message.replace(/^Streamable HTTP error: /, "").slice(0, 200)}`);
  }
  if (error instanceof McpError) {
    if (error.code === ErrorCode.RequestTimeout) {
      return target.kind === "remote"
        ? say(`${host} did not answer within ${Math.round(timeoutMs / 1000)} s (raise it with --timeout).`)
        : say(`The tool did not finish within ${Math.round(timeoutMs / 1000)} s (raise it with --timeout).`);
    }
    if (error.code === ErrorCode.ConnectionClosed) return say(`The connection to ${host} closed unexpectedly.`);
    return say(`${host}: ${error.message}`);
  }
  const cause = causeOf(error);
  const message = error instanceof Error ? error.message : String(error);
  if (target.kind === "remote" && (error instanceof TypeError || cause)) {
    const code = cause?.code ?? "";
    if (code === "ECONNREFUSED") return say(`Cannot connect to ${host}: connection refused. Is the server running?`);
    if (code === "ENOTFOUND" || code === "EAI_AGAIN") return say(`Cannot find host ${target.url.hostname}: check the URL or your network.`);
    if (code === "ETIMEDOUT" || code === "UND_ERR_CONNECT_TIMEOUT") return say(`Connecting to ${host} timed out.`);
    if (/redirect/i.test(cause?.message ?? "")) {
      return say(`${host} answered with a redirect, which is not followed when a key or token is sent: use the final URL.`);
    }
    if (/cert|ssl|tls/i.test(`${code} ${cause?.message ?? ""}`)) {
      return say(`TLS error talking to ${host}: ${cause?.message ?? code}`);
    }
    return say(`Cannot reach ${host}: ${cause?.message ?? message}`);
  }
  if (error instanceof Error && error.name === "AbortError") return say(`The request to ${host} was aborted.`);
  return say(`${target.kind === "remote" ? `${host}: ` : ""}${message}`);
}
