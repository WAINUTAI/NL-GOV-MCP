import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { run, type CliIo } from "../../src/cli/run.js";

/** A fresh, empty directory used as NLGOV_CONFIG_DIR and as cwd (so no real .env or config is read). */
export function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "nlgov-cli-test-"));
}

export interface CliRun {
  code: number;
  stdout: string;
  stderr: string;
}

export interface RunOptions {
  env?: NodeJS.ProcessEnv;
  stdin?: string;
  openBrowser?: (url: string) => void;
  loginTimeoutMs?: number;
}

/** Run the CLI in-process against a temp config dir, capturing stdout and stderr. */
export async function runCli(dir: string, argv: string[], options: RunOptions = {}): Promise<CliRun> {
  let stdout = "";
  let stderr = "";
  const io: CliIo = {
    stdout: { write: (s: string) => (stdout += s), columns: 100 },
    stderr: { write: (s: string) => (stderr += s) },
    stdin: options.stdin === undefined ? undefined : Readable.from([options.stdin]),
    env: { NLGOV_CONFIG_DIR: dir, ...(options.env ?? {}) },
    cwd: dir,
    openBrowser: options.openBrowser ?? (() => undefined),
    loginTimeoutMs: options.loginTimeoutMs,
  };
  const code = await run(argv, io);
  return { code, stdout, stderr };
}

export interface StubRequest {
  method: string;
  path: string;
  headers: http.IncomingHttpHeaders;
  body: string;
}

export interface Stub {
  origin: string;
  mcpUrl: string;
  requests: StubRequest[];
  close: () => Promise<void>;
}

export const STUB_TOOLS = [
  {
    name: "echo",
    description: "Echo the arguments back. Used by the CLI tests.",
    inputSchema: {
      type: "object",
      properties: { text: { type: "string" }, count: { type: "integer", minimum: 1 } },
      required: ["text"],
    },
  },
];

type Handler = (req: StubRequest, res: http.ServerResponse) => boolean;

/** Answer one JSON-RPC message as a stateless MCP server with JSON replies. */
function answerMcp(message: { id?: number | string; method: string; params?: Record<string, unknown> }, res: http.ServerResponse): void {
  if (message.id === undefined) {
    res.writeHead(202).end();
    return;
  }
  let result: unknown;
  if (message.method === "initialize") {
    result = {
      protocolVersion: message.params?.protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name: "stub-mcp", version: "9.9.9" },
    };
  } else if (message.method === "tools/list") {
    result = { tools: STUB_TOOLS };
  } else if (message.method === "tools/call") {
    const args = (message.params?.arguments ?? {}) as Record<string, unknown>;
    result =
      args.text === "fail"
        ? { content: [{ type: "text", text: "echo failed on purpose" }], isError: true }
        : { content: [{ type: "text", text: JSON.stringify({ echoed: args }) }], structuredContent: { echoed: args } };
  } else {
    res.writeHead(200, { "content-type": "application/json" }).end(
      JSON.stringify({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Method not found" } }),
    );
    return;
  }
  res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
}

export interface StubOptions {
  /** Status for every /mcp request instead of answering (e.g. 404). */
  status?: number;
  /** Require this x-api-key header on /mcp, else 401. */
  apiKey?: string;
  /** Checked before /mcp; return true when it answered the request. */
  before?: Handler;
  /** Require a bearer token on /mcp for which this returns true, else 401 with resource metadata. */
  bearer?: (token: string) => boolean;
}

/** A small Streamable HTTP MCP server (stateless, JSON replies) on 127.0.0.1 with a random port. */
export async function startStub(options: StubOptions = {}): Promise<Stub> {
  const requests: StubRequest[] = [];
  let origin = "";
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const url = new URL(req.url ?? "/", origin);
      const entry: StubRequest = { method: req.method ?? "", path: url.pathname + url.search, headers: req.headers, body: Buffer.concat(chunks).toString("utf8") };
      requests.push(entry);
      if (options.before?.(entry, res)) return;
      if (url.pathname !== "/mcp") {
        res.writeHead(404).end();
        return;
      }
      if (options.status) {
        res.writeHead(options.status, { "content-type": "text/plain" }).end("stub status");
        return;
      }
      if (options.apiKey !== undefined && req.headers["x-api-key"] !== options.apiKey) {
        res.writeHead(401, { "content-type": "application/json" }).end(JSON.stringify({ error: "unauthorized" }));
        return;
      }
      if (options.bearer) {
        const header = req.headers.authorization ?? "";
        const token = header.startsWith("Bearer ") ? header.slice(7) : "";
        if (!options.bearer(token)) {
          res
            .writeHead(401, { "www-authenticate": `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"` })
            .end();
          return;
        }
      }
      if (req.method !== "POST") {
        res.writeHead(405, { allow: "POST" }).end();
        return;
      }
      answerMcp(JSON.parse(entry.body), res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    origin,
    mcpUrl: `${origin}/mcp`,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

export interface OAuthStubState {
  codes: Map<string, { challenge: string; redirectUri: string }>;
  accessTokens: Set<string>;
  refreshTokens: Set<string>;
  registrations: number;
  issued: number;
}

const s256 = (verifier: string): string => createHash("sha256").update(verifier).digest("base64url");

/**
 * MCP stub plus an authorization server: RFC 9728 and RFC 8414 metadata, dynamic
 * registration, an /authorize that redirects straight back with a code, and a
 * /token that checks PKCE and rotates refresh tokens.
 */
export async function startOAuthStub(): Promise<Stub & { state: OAuthStubState }> {
  const state: OAuthStubState = { codes: new Map(), accessTokens: new Set(), refreshTokens: new Set(), registrations: 0, issued: 0 };
  let origin = "";
  const json = (res: http.ServerResponse, status: number, body: unknown): true => {
    res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    return true;
  };
  const issue = (res: http.ServerResponse): true => {
    state.issued++;
    const access = `access-${state.issued}-${Math.random().toString(36).slice(2)}`;
    const refresh = `refresh-${state.issued}-${Math.random().toString(36).slice(2)}`;
    state.accessTokens.add(access);
    state.refreshTokens.add(refresh);
    return json(res, 200, { access_token: access, token_type: "Bearer", expires_in: 3600, refresh_token: refresh });
  };
  const stub = await startStub({
    bearer: (token) => state.accessTokens.has(token),
    before: (req, res) => {
      origin ||= `http://${req.headers.host}`;
      const url = new URL(req.path, origin);
      if (url.pathname.startsWith("/.well-known/oauth-protected-resource")) {
        return json(res, 200, { resource: `${origin}/mcp`, authorization_servers: [origin] });
      }
      if (url.pathname === "/.well-known/oauth-authorization-server") {
        return json(res, 200, {
          issuer: origin,
          authorization_endpoint: `${origin}/authorize`,
          token_endpoint: `${origin}/token`,
          registration_endpoint: `${origin}/register`,
          response_types_supported: ["code"],
          grant_types_supported: ["authorization_code", "refresh_token"],
          code_challenge_methods_supported: ["S256"],
          token_endpoint_auth_methods_supported: ["none"],
        });
      }
      if (url.pathname === "/register" && req.method === "POST") {
        state.registrations++;
        const metadata = JSON.parse(req.body) as Record<string, unknown>;
        return json(res, 201, { ...metadata, client_id: `client-${state.registrations}`, client_id_issued_at: 1 });
      }
      if (url.pathname === "/authorize") {
        const redirectUri = url.searchParams.get("redirect_uri") ?? "";
        const target = new URL(redirectUri);
        if (target.hostname !== "127.0.0.1" || url.searchParams.get("code_challenge_method") !== "S256") {
          return json(res, 400, { error: "invalid_request" });
        }
        const code = `code-${Math.random().toString(36).slice(2)}`;
        state.codes.set(code, { challenge: url.searchParams.get("code_challenge") ?? "", redirectUri });
        target.searchParams.set("code", code);
        target.searchParams.set("state", url.searchParams.get("state") ?? "");
        res.writeHead(302, { location: target.href }).end();
        return true;
      }
      if (url.pathname === "/token" && req.method === "POST") {
        const form = new URLSearchParams(req.body);
        if (form.get("grant_type") === "authorization_code") {
          const entry = state.codes.get(form.get("code") ?? "");
          if (!entry || s256(form.get("code_verifier") ?? "") !== entry.challenge || form.get("redirect_uri") !== entry.redirectUri) {
            return json(res, 400, { error: "invalid_grant" });
          }
          state.codes.delete(form.get("code") ?? "");
          return issue(res);
        }
        if (form.get("grant_type") === "refresh_token") {
          const token = form.get("refresh_token") ?? "";
          if (!state.refreshTokens.delete(token)) return json(res, 400, { error: "invalid_grant" });
          return issue(res);
        }
        return json(res, 400, { error: "unsupported_grant_type" });
      }
      return false;
    },
  });
  return { ...stub, state };
}
