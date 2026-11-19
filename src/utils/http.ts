import type { IncomingMessage } from "node:http";
import { Agent as HttpsAgent, request as httpsRequest } from "node:https";
import { Readable } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import tls from "node:tls";
import zlib from "node:zlib";
import {
  ConnectorQueueFullError,
  acquireConnectorSlot,
  getCircuitDecision,
  getConnectorCacheTtlMs,
  getHttpCache,
  inferConnectorName,
  makeHttpCacheKey,
  markConnectorCacheHit,
  markConnectorCall,
  markConnectorFailure,
  markConnectorSuccess,
  peekCircuitOpen,
  setHttpCache,
} from "./connector-runtime.js";
import { logger } from "./logger.js";

const MAX_ERROR_ENDPOINT_CHARS = 500;

export class SourceRequestError extends Error {
  public readonly status?: number;
  public readonly code:
    | "timeout"
    | "http_error"
    | "rate_limited"
    | "malformed_response"
    | "network_error"
    | "circuit_open";
  public readonly retryAfter?: number;
  public readonly endpoint: string;
  /**
   * A source's own explanation of this failure, which mapSourceError adds to the
   * message (e.g. that a 429 is the limit of the API key, not an outage).
   */
  public readonly hint?: string;
  /** Replaces mapSourceError's generic suggestion when the source knows a better one. */
  public readonly suggestion?: string;

  constructor(args: {
    message: string;
    endpoint: string;
    code: SourceRequestError["code"];
    status?: number;
    retryAfter?: number;
    hint?: string;
    suggestion?: string;
  }) {
    super(args.message);
    this.name = "SourceRequestError";
    // The endpoint ends up in error details: a URL carrying a 10,000-character query is cut, not echoed.
    this.endpoint = args.endpoint.length > MAX_ERROR_ENDPOINT_CHARS
      ? `${args.endpoint.slice(0, MAX_ERROR_ENDPOINT_CHARS)}… (${args.endpoint.length} tekens)`
      : args.endpoint;
    this.code = args.code;
    this.status = args.status;
    this.retryAfter = args.retryAfter;
    this.hint = args.hint;
    this.suggestion = args.suggestion;
  }
}

export interface RequestOptions {
  headers?: Record<string, string>;
  query?: Record<string, string | number | boolean | undefined | null>;
  timeoutMs?: number;
  retries?: number;
  connector?: string;
  cacheTtlMs?: number;
  disableCache?: boolean;
  /** Cap on the decoded response body in bytes. Defaults to MAX_RESPONSE_BYTES. */
  maxResponseBytes?: number;
  /**
   * The least time between the starts of two requests of this connector that go to
   * the network (a cache hit does not count, a retry does), as a site's robots.txt
   * Crawl-delay asks. Requests side by side wait their turn. Kept per process.
   */
  crawlDelayMs?: number;
  /**
   * "binary" returns the raw bytes instead of a UTF-8 string. Binary responses
   * are never cached: the response cache holds strings and a PDF-sized payload
   * would evict everything useful in it.
   */
  responseType?: "text" | "binary";
  /**
   * timeoutMs is a time budget the caller chose, shorter than the connector's own
   * default: running out of it says nothing about the upstream, so such a timeout
   * does not count toward the connector's circuit breaker, which every caller shares.
   */
  callerBudget?: boolean;
  /**
   * Extra certificates (PEM) to trust next to Node's default CA list, for a host
   * that sends an incomplete chain: its missing intermediate goes here. Used only
   * once fetch refuses that chain, and only for the origin of the first URL; a
   * redirect to another origin goes out without it (see fetchWithTimeout). The
   * normal verification stays in force (hostname, validity, chain up to a root of
   * Node's own CA list): this only supplies a missing link.
   */
  extraCa?: readonly string[];
}

export interface HttpMeta {
  /** The URL requested (with its query); see finalUrl for where redirects led. */
  url: string;
  /** The URL that answered, when redirects led away from `url`. */
  finalUrl?: string;
  status: number;
  elapsedMs: number;
  method: "GET" | "POST";
  connector: string;
  cacheHit: boolean;
  cacheTtlRemainingS?: number;
  queueWaitMs?: number;
}

const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_RETRIES = 2;
const DEFAULT_QUEUE_TIMEOUT_MS = 30_000;
/** Hard cap on a single decoded response body. Guards against upstream OOM. */
const MAX_RESPONSE_BYTES = 12 * 1024 * 1024;
/** Never honor a Retry-After longer than this (seconds) — a slot must not be held indefinitely. */
const MAX_RETRY_AFTER_S = 30;
/** Redirects followed per request; one more fails the attempt. */
const MAX_REDIRECTS = 5;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
/** The only headers that go along once a redirect leaves the first URL's origin. */
const CROSS_ORIGIN_HEADERS = new Set(["user-agent", "accept", "content-type"]);
/** Headers that describe a request body; dropped with the body when a redirect turns a POST into a GET. */
const BODY_HEADERS = new Set(["content-type", "content-encoding", "content-language", "content-location"]);

/** Per connector with a crawl delay: when its next network request may start (epoch ms). */
const nextCrawlStart = new Map<string, number>();
let crawlDelaysEnabled = true;

/**
 * Waits until this connector may start its next network request under its crawl
 * delay and books the start after it, so requests sent side by side are spaced too.
 */
async function awaitCrawlDelay(connector: string, delayMs: number | undefined): Promise<void> {
  if (!crawlDelaysEnabled || !delayMs || delayMs <= 0) return;
  const now = Date.now();
  const start = Math.max(now, nextCrawlStart.get(connector) ?? 0);
  nextCrawlStart.set(connector, start + delayMs);
  if (start > now) await sleep(start - now);
}

/**
 * Turns RequestOptions.crawlDelayMs on or off and forgets the booked starts; returns
 * the previous setting. For test isolation: a mocked source answers at once, so a
 * tool test would otherwise wait the full delay between its requests (the spacing
 * itself is tested apart).
 */
export function setCrawlDelaysEnabled(enabled: boolean): boolean {
  const before = crawlDelaysEnabled;
  crawlDelaysEnabled = enabled;
  nextCrawlStart.clear();
  return before;
}

/** Query keys that must be masked before a URL is logged. */
const SENSITIVE_QUERY_KEYS = new Set([
  "api_key",
  "apikey",
  "key",
  "token",
  "access_token",
  "subscription-key",
  "ocp-apim-subscription-key",
  "x-api-key",
  "app_key",
  "app_id",
]);

function withQuery(url: string, query?: RequestOptions["query"]): string {
  if (!query) return url;
  const u = new URL(url);
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null) continue;
    u.searchParams.set(key, String(value));
  }
  return u.toString();
}

/** Mask sensitive query parameters (API keys/tokens) so they never reach the logs. */
function redactUrl(url: string): string {
  try {
    const u = new URL(url);
    let changed = false;
    for (const key of [...u.searchParams.keys()]) {
      if (SENSITIVE_QUERY_KEYS.has(key.toLowerCase())) {
        u.searchParams.set(key, "***");
        changed = true;
      }
    }
    return changed ? u.toString() : url;
  } catch {
    return url;
  }
}

function parseRetryAfter(headerValue: string | null): number | undefined {
  if (!headerValue) return undefined;
  const asNum = Number(headerValue);
  if (!Number.isNaN(asNum)) return asNum;
  const dt = Date.parse(headerValue);
  if (!Number.isNaN(dt)) {
    const seconds = Math.max(0, Math.round((dt - Date.now()) / 1000));
    return seconds;
  }
  return undefined;
}

function keepHeaders(headers: Record<string, string>, keep: (name: string) => boolean): Record<string, string> {
  return Object.fromEntries(Object.entries(headers).filter(([name]) => keep(name.toLowerCase())));
}

/**
 * Node's own CA list: tls.getCACertificates("default") where it exists (Node 22.15+;
 * it also holds NODE_EXTRA_CA_CERTS and, under --use-system-ca, the system store),
 * else the bundled Mozilla roots.
 */
function defaultCaCertificates(): readonly string[] {
  return typeof tls.getCACertificates === "function" ? tls.getCACertificates("default") : tls.rootCertificates;
}

/** One keep-alive agent per set of extra certificates, trusting Node's CA list plus those. */
const extraCaAgents = new Map<string, HttpsAgent>();

function extraCaAgent(extraCa: readonly string[]): HttpsAgent {
  const key = extraCa.join("\n");
  let agent = extraCaAgents.get(key);
  if (!agent) {
    // Default verification: rejectUnauthorized stays true and the hostname is checked.
    agent = new HttpsAgent({ keepAlive: true, ca: [...defaultCaCertificates(), ...extraCa] });
    extraCaAgents.set(key, agent);
  }
  return agent;
}

const NULL_BODY_STATUSES = new Set([204, 205, 304]);

/** The response body, decompressed when the source compressed it (fetch does this itself). */
function decodedBody(res: IncomingMessage): Readable {
  const encoding = String(res.headers["content-encoding"] ?? "").trim().toLowerCase();
  const decoder =
    encoding === "gzip" || encoding === "x-gzip" ? zlib.createGunzip()
    : encoding === "br" ? zlib.createBrotliDecompress()
    : undefined;
  if (!decoder) return res;
  res.on("error", (error) => decoder.destroy(error));
  return res.pipe(decoder);
}

/** The TLS errors of a chain Node cannot complete: the ones extra certificates can mend. */
const INCOMPLETE_CHAIN_CODES = new Set(["UNABLE_TO_VERIFY_LEAF_SIGNATURE", "UNABLE_TO_GET_ISSUER_CERT_LOCALLY"]);

function isIncompleteChainError(error: unknown): boolean {
  const cause = error instanceof Error ? (error as { cause?: { code?: unknown } }).cause : undefined;
  return typeof cause?.code === "string" && INCOMPLETE_CHAIN_CODES.has(cause.code);
}

/** Origins whose chain fetch could not complete: their extraCa requests skip fetch from then on (per process). */
const extraCaOrigins = new Set<string>();

/**
 * One request over node:https under the given agent, answered as a fetch Response,
 * so the rest of request() (redirects, body cap, timeouts) treats it as any other.
 * Used for RequestOptions.extraCa: the built-in fetch takes no CA option, and its
 * `dispatcher` would need an undici Agent of the same major version as the undici
 * bundled in that Node release (6 in Node 22, 7 in Node 24), which no single npm
 * dependency matches. Redirects are not followed here, as fetch with redirect "manual".
 */
function fetchWithAgent(
  url: string,
  init: { method: "GET" | "POST"; headers: Record<string, string>; body?: string; signal: AbortSignal },
  agent: HttpsAgent,
): Promise<Response> {
  return new Promise((resolve, reject) => {
    const req = httpsRequest(
      url,
      { method: init.method, headers: { "accept-encoding": "gzip, br", ...init.headers }, agent, signal: init.signal },
      (res) => {
        try {
          const status = res.statusCode ?? 0;
          const headers = new Headers();
          for (let i = 0; i + 1 < res.rawHeaders.length; i += 2) headers.append(res.rawHeaders[i], res.rawHeaders[i + 1]);
          if (NULL_BODY_STATUSES.has(status)) {
            res.resume();
            resolve(new Response(null, { status, headers }));
            return;
          }
          const body = decodedBody(res);
          if (body !== res) {
            headers.delete("content-encoding");
            headers.delete("content-length");
          }
          resolve(new Response(Readable.toWeb(body) as unknown as ReadableStream<Uint8Array>, { status, headers }));
        } catch (error) {
          res.destroy();
          reject(error);
        }
      },
    );
    req.on("error", reject);
    req.end(init.body);
  });
}

/**
 * fetch under one header-phase timeout for the whole redirect chain. Redirects are
 * followed here, not by fetch: fetch keeps custom headers such as an API key on a
 * redirect to another origin. Once a hop leaves the origin of the first URL, only
 * the generic headers go along, also on later hops. The method changes as fetch
 * changes it: 301/302/303 turn a POST into a GET without body, 307/308 keep both.
 *
 * With extraCa, a hop to the first URL's origin that fetch refuses for an incomplete
 * chain is sent again over https with those extra certificates trusted (see
 * fetchWithAgent), and that origin's later extraCa requests go that way at once. So
 * a site that sends its full chain costs nothing extra, every other failure stays
 * as it was, and a hop to another origin never gets the extra certificates.
 */
async function fetchWithTimeout(
  url: string,
  init: { method: "GET" | "POST"; headers: Record<string, string>; body?: string },
  timeoutMs: number,
  extraCa?: readonly string[],
): Promise<{ response: Response; url: string }> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  let current = url;
  let { method, headers, body } = init;
  try {
    const origin = new URL(url).origin;
    const agent = extraCa?.length && origin.startsWith("https:") ? extraCaAgent(extraCa) : undefined;
    for (let hop = 0; ; hop += 1) {
      const withAgent = agent && new URL(current).origin === origin ? agent : undefined;
      let response: Response;
      if (withAgent && extraCaOrigins.has(origin)) {
        response = await fetchWithAgent(current, { method, headers, body, signal: controller.signal }, withAgent);
      } else {
        try {
          response = await fetch(current, { method, headers, body, redirect: "manual", signal: controller.signal });
        } catch (error) {
          if (!withAgent || !isIncompleteChainError(error)) throw error;
          extraCaOrigins.add(origin);
          logger.info({ origin }, "source_request_extra_ca");
          response = await fetchWithAgent(current, { method, headers, body, signal: controller.signal }, withAgent);
        }
      }
      const location = REDIRECT_STATUSES.has(response.status) ? response.headers.get("location") : null;
      if (location === null) return { response, url: current };

      void response.body?.cancel().catch(() => {});
      if (hop >= MAX_REDIRECTS) throw new Error(`More than ${MAX_REDIRECTS} redirects`);
      const next = new URL(location, current);
      if (next.protocol !== "https:" && next.protocol !== "http:") {
        throw new Error(`Redirect to unsupported protocol '${next.protocol}'`);
      }
      if (method === "POST" && response.status !== 307 && response.status !== 308) {
        method = "GET";
        body = undefined;
        headers = keepHeaders(headers, (name) => !BODY_HEADERS.has(name));
      }
      if (next.origin !== origin) headers = keepHeaders(headers, (name) => CROSS_ORIGIN_HEADERS.has(name));
      current = next.toString();
    }
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Read a response body fully, but bounded by BOTH a timeout and a byte cap.
 *
 * The header-phase timeout (fetchWithTimeout) is already cleared once the
 * response headers arrive, so without this the body read is unbounded: a source
 * that streams the body slowly (or never finishes) would hang the caller and
 * hold the connector slot. The byte cap guards against a huge payload OOM'ing
 * the process (and, downstream, the in-memory cache).
 */
async function readBodyCapped(
  response: Response,
  timeoutMs: number,
  maxBytes: number,
  endpoint: string,
): Promise<Uint8Array> {
  const body = response.body;
  if (!body) {
    // No readable stream (rare) — guard the buffered read with a deadline.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () =>
          reject(
            new SourceRequestError({
              message: `Timed out reading response body after ${timeoutMs}ms`,
              endpoint,
              code: "timeout",
            }),
          ),
        timeoutMs,
      );
    });
    try {
      const buffer = await Promise.race([response.arrayBuffer(), deadline]);
      const bytes = new Uint8Array(buffer);
      if (bytes.byteLength > maxBytes) {
        throw new SourceRequestError({
          message: `Response body exceeded ${maxBytes} bytes`,
          endpoint,
          code: "malformed_response",
        });
      }
      return bytes;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    void reader.cancel().catch(() => {});
  }, timeoutMs);

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        received += value.byteLength;
        if (received > maxBytes) {
          void reader.cancel().catch(() => {});
          throw new SourceRequestError({
            message: `Response body exceeded ${maxBytes} bytes`,
            endpoint,
            code: "malformed_response",
          });
        }
        chunks.push(value);
      }
    }
  } finally {
    clearTimeout(timer);
  }

  if (timedOut) {
    throw new SourceRequestError({
      message: `Timed out reading response body after ${timeoutMs}ms`,
      endpoint,
      code: "timeout",
    });
  }

  const merged = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

interface CachedHttpPayload {
  status: number;
  headers: Array<[string, string]>;
  body: string;
  finalUrl?: string;
}

interface RequestOutcome {
  bodyText: string;
  /** Raw bytes — only populated for responseType: "binary". */
  bodyBytes?: Uint8Array;
  status: number;
  headers: Headers;
  meta: HttpMeta;
}

function countsTowardCircuit(error: SourceRequestError): boolean {
  if (error.code === "timeout") return true;
  if (error.code === "rate_limited") return true;
  if (error.code === "network_error") return true;
  if (error.code === "http_error" && (error.status ?? 0) >= 500) return true;
  return false;
}

async function request(
  method: "GET" | "POST",
  url: string,
  options: RequestOptions = {},
  body?: unknown,
): Promise<RequestOutcome> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const retries = options.retries ?? DEFAULT_RETRIES;
  const maxBytes = options.maxResponseBytes ?? MAX_RESPONSE_BYTES;
  const binary = options.responseType === "binary";
  const fullUrl = withQuery(url, options.query);
  const safeUrl = redactUrl(fullUrl);
  const connector = options.connector ?? inferConnectorName(fullUrl);

  const cacheEnabled =
    !binary && !options.disableCache && (method === "GET" || method === "POST");
  const cacheTtlMs = options.cacheTtlMs ?? getConnectorCacheTtlMs(connector);
  const cacheKey = cacheEnabled
    ? makeHttpCacheKey({ connector, method, url: fullUrl, body })
    : undefined;

  markConnectorCall(connector);

  if (cacheEnabled && cacheKey) {
    const cached = getHttpCache<CachedHttpPayload>(cacheKey);
    if (cached) {
      markConnectorCacheHit(connector);
      const meta: HttpMeta = {
        url: fullUrl,
        ...(cached.value.finalUrl ? { finalUrl: cached.value.finalUrl } : {}),
        status: cached.value.status,
        elapsedMs: 0,
        method,
        connector,
        cacheHit: true,
        cacheTtlRemainingS: cached.ttlRemainingS,
        queueWaitMs: 0,
      };

      logger.info(
        {
          method,
          url: safeUrl,
          connector,
          status: cached.value.status,
          elapsedMs: 0,
          cacheHit: true,
          cacheTtlRemainingS: cached.ttlRemainingS,
        },
        "source_request_cache_hit",
      );

      return {
        bodyText: cached.value.body,
        status: cached.value.status,
        headers: new Headers(cached.value.headers),
        meta,
      };
    }
  }

  const circuitOpenError = (retryAfterS: number) =>
    new SourceRequestError({
      message: `Circuit open for connector '${connector}'`,
      endpoint: fullUrl,
      code: "circuit_open",
      status: 503,
      retryAfter: retryAfterS,
    });

  const circuit = getCircuitDecision(connector);
  if (circuit.open) throw circuitOpenError(circuit.retryAfterS);
  // This request is the half-open probe: checking again must not ask for the probe a second time.
  let holdsProbe = circuit.probe;

  const queueStart = Date.now();
  let releaseSlot: (() => void) | undefined;

  try {
    releaseSlot = await acquireConnectorSlot(connector, DEFAULT_QUEUE_TIMEOUT_MS);
  } catch (queueError) {
    // A full queue fails at once; like a queue timeout it does not count toward
    // the circuit, and marking it frees the probe when this request held it.
    const error = queueError instanceof ConnectorQueueFullError
      ? new SourceRequestError({
          message: queueError.message,
          endpoint: fullUrl,
          code: "rate_limited",
          status: 503,
          retryAfter: 1,
        })
      : new SourceRequestError({
          message: `Request queue timeout after ${DEFAULT_QUEUE_TIMEOUT_MS}ms`,
          endpoint: fullUrl,
          code: "timeout",
        });
    markConnectorFailure(connector, {
      countTowardCircuit: false,
      responseTimeMs: Date.now() - queueStart,
    });
    throw error;
  }

  const queueWaitMs = Date.now() - queueStart;

  let attempt = 0;
  let lastError: unknown;

  try {
    while (attempt <= retries) {
      // Other requests may have opened the circuit while this one waited for its
      // slot or for its retry: then it ends here, as a new request would.
      const recheck = holdsProbe ? peekCircuitOpen(connector) : getCircuitDecision(connector);
      if (recheck.open) throw circuitOpenError(recheck.retryAfterS);
      if ("probe" in recheck && recheck.probe) holdsProbe = true;

      await awaitCrawlDelay(connector, options.crawlDelayMs);
      const started = Date.now();
      attempt += 1;

      try {
        const { response, url: answeredUrl } = await fetchWithTimeout(
          fullUrl,
          {
            method,
            headers: {
              "User-Agent": "nl-gov-mcp/0.1.0",
              ...(body ? { "Content-Type": "application/json" } : {}),
              ...(options.headers ?? {}),
            },
            body: body ? JSON.stringify(body) : undefined,
          },
          timeoutMs,
          options.extraCa,
        );

        const networkElapsedMs = Date.now() - started;
        const totalElapsedMs = Date.now() - queueStart;
        const finalUrl = answeredUrl !== fullUrl ? answeredUrl : undefined;

        logger.info(
          {
            method,
            url: safeUrl,
            ...(finalUrl ? { finalUrl: redactUrl(finalUrl) } : {}),
            connector,
            status: response.status,
            attempt,
            networkElapsedMs,
            elapsedMs: totalElapsedMs,
            queueWaitMs,
          },
          "source_request",
        );

        if (response.status === 429) {
          const retryAfter = parseRetryAfter(response.headers.get("retry-after"));
          if (attempt <= retries) {
            const waitS = Math.min(retryAfter ?? Math.pow(2, attempt), MAX_RETRY_AFTER_S);
            await sleep(waitS * 1000);
            continue;
          }

          const error = new SourceRequestError({
            message: `Rate limited by source (${safeUrl})`,
            endpoint: fullUrl,
            code: "rate_limited",
            status: 429,
            retryAfter,
          });
          markConnectorFailure(connector, {
            countTowardCircuit: true,
            responseTimeMs: totalElapsedMs,
          });
          throw error;
        }

        if (response.status >= 500) {
          if (attempt <= retries) {
            await sleep(Math.pow(2, attempt) * 300);
            continue;
          }

          const error = new SourceRequestError({
            message: `Source request failed with status ${response.status}`,
            endpoint: fullUrl,
            code: "http_error",
            status: response.status,
          });
          markConnectorFailure(connector, {
            countTowardCircuit: true,
            responseTimeMs: totalElapsedMs,
          });
          throw error;
        }

        if (!response.ok) {
          const error = new SourceRequestError({
            message: `Source request failed with status ${response.status}`,
            endpoint: fullUrl,
            code: "http_error",
            status: response.status,
          });
          markConnectorFailure(connector, {
            countTowardCircuit: false,
            responseTimeMs: totalElapsedMs,
          });
          throw error;
        }

        // Read the body under a bounded timeout + byte cap (see readBodyCapped).
        const bodyBytes = await readBodyCapped(response, timeoutMs, maxBytes, fullUrl);
        const bodyText = binary ? "" : new TextDecoder("utf-8").decode(bodyBytes);

        if (cacheEnabled && cacheKey && cacheTtlMs > 0) {
          const headerPairs: Array<[string, string]> = [];
          response.headers.forEach((value, key) => {
            headerPairs.push([key, value]);
          });

          setHttpCache(
            cacheKey,
            {
              status: response.status,
              headers: headerPairs,
              body: bodyText,
              ...(finalUrl ? { finalUrl } : {}),
            } satisfies CachedHttpPayload,
            cacheTtlMs,
            connector,
            bodyBytes.byteLength,
          );
        }

        markConnectorSuccess(connector, totalElapsedMs);

        return {
          bodyText,
          ...(binary ? { bodyBytes } : {}),
          status: response.status,
          headers: response.headers,
          meta: {
            url: fullUrl,
            ...(finalUrl ? { finalUrl } : {}),
            status: response.status,
            elapsedMs: totalElapsedMs,
            method,
            connector,
            cacheHit: false,
            queueWaitMs,
          },
        };
      } catch (error) {
        lastError = error;

        if (error instanceof SourceRequestError) {
          // Mark failures for final SourceRequestErrors not already marked above
          // (body-read timeout/size errors and the pre-marked ones fall here).
          if (
            error.code === "timeout" ||
            error.code === "network_error" ||
            error.code === "malformed_response"
          ) {
            markConnectorFailure(connector, {
              countTowardCircuit: countsTowardCircuit(error) && !(options.callerBudget && error.code === "timeout"),
              responseTimeMs: Date.now() - queueStart,
            });
          }
          throw error;
        }

        if (error instanceof Error && error.name === "AbortError") {
          if (attempt <= retries) {
            await sleep(Math.pow(2, attempt) * 250);
            continue;
          }

          const timeoutError = new SourceRequestError({
            message: `Source timeout after ${timeoutMs}ms`,
            endpoint: fullUrl,
            code: "timeout",
          });
          // A timeout under the caller's own budget does not open the shared circuit.
          markConnectorFailure(connector, {
            countTowardCircuit: !options.callerBudget,
            responseTimeMs: Date.now() - queueStart,
          });
          throw timeoutError;
        }

        if (attempt <= retries) {
          await sleep(Math.pow(2, attempt) * 250);
          continue;
        }

        const networkError = new SourceRequestError({
          message:
            error instanceof Error
              ? error.message
              : "Network error while contacting source",
          endpoint: fullUrl,
          code: "network_error",
        });
        markConnectorFailure(connector, {
          countTowardCircuit: true,
          responseTimeMs: Date.now() - queueStart,
        });
        throw networkError;
      }
    }
  } finally {
    releaseSlot?.();
  }

  const fallbackError = new SourceRequestError({
    message:
      lastError instanceof Error ? lastError.message : "Unhandled request failure",
    endpoint: fullUrl,
    code: "network_error",
  });
  markConnectorFailure(connector, {
    countTowardCircuit: true,
    responseTimeMs: Date.now() - queueStart,
  });
  throw fallbackError;
}

export async function getJson<T>(
  url: string,
  options: RequestOptions = {},
): Promise<{ data: T; meta: HttpMeta }> {
  const { bodyText, meta } = await request("GET", url, options);
  try {
    const data = JSON.parse(bodyText) as T;
    return { data, meta };
  } catch (error) {
    markConnectorFailure(meta.connector, {
      countTowardCircuit: false,
      responseTimeMs: meta.elapsedMs,
    });
    throw new SourceRequestError({
      message:
        error instanceof Error ? error.message : "Failed to parse JSON response",
      endpoint: meta.url,
      code: "malformed_response",
      status: meta.status,
    });
  }
}

export async function getText(
  url: string,
  options: RequestOptions = {},
): Promise<{ data: string; meta: HttpMeta }> {
  const { bodyText, meta } = await request("GET", url, options);
  return { data: bodyText, meta };
}

/**
 * Fetch a binary resource (PDF, image, archive) with the same resilience stack as
 * getJson/getText. Never cached — see RequestOptions.responseType.
 */
export async function getBinary(
  url: string,
  options: RequestOptions = {},
): Promise<{ data: Uint8Array; contentType: string; meta: HttpMeta }> {
  const { bodyBytes, headers, meta } = await request("GET", url, {
    ...options,
    responseType: "binary",
  });

  return {
    data: bodyBytes ?? new Uint8Array(0),
    contentType: (headers.get("content-type") ?? "").toLowerCase(),
    meta,
  };
}

export async function postJson<T>(
  url: string,
  body: unknown,
  options: RequestOptions = {},
): Promise<{ data: T; meta: HttpMeta }> {
  const { bodyText, meta } = await request("POST", url, options, body);
  try {
    const data = JSON.parse(bodyText) as T;
    return { data, meta };
  } catch (error) {
    markConnectorFailure(meta.connector, {
      countTowardCircuit: false,
      responseTimeMs: meta.elapsedMs,
    });
    throw new SourceRequestError({
      message:
        error instanceof Error ? error.message : "Failed to parse JSON response",
      endpoint: meta.url,
      code: "malformed_response",
      status: meta.status,
    });
  }
}
