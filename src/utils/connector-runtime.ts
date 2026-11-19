import { createHash } from "node:crypto";

export type ConnectorCategory =
  | "static"
  | "semi_live"
  | "live"
  | "discovery"
  | "other";

const TTL_BY_CATEGORY_MS: Record<ConnectorCategory, number> = {
  static: 60 * 60 * 1000,
  semi_live: 10 * 60 * 1000,
  live: 2 * 60 * 1000,
  discovery: 30 * 60 * 1000,
  other: 10 * 60 * 1000,
};

const CONNECTOR_CATEGORY: Record<string, ConnectorCategory> = {
  cbs: "static",
  rijksbegroting: "static",
  duo: "static",
  eurostat: "static",

  tweede_kamer: "semi_live",
  rechtspraak: "semi_live",
  officiele_bekendmakingen: "semi_live",
  rijksoverheid: "semi_live",
  data_overheid: "semi_live",
  pdok_bag: "semi_live",
  data_europa: "semi_live",

  luchtmeetnet: "live",
  // Split from `luchtmeetnet` so the intermittently-502 /measurements endpoint
  // cannot trip the breaker for its own fallback and reference data.
  luchtmeetnet_lki: "live",
  luchtmeetnet_stations: "static",
  ndw: "live",
  rdw: "live",
  rws_waterdata: "live",
  knmi: "live",

  ngr: "discovery",
  rivm: "discovery",
  ori: "discovery",
  api_register: "discovery",
  // The register's public website pages, read when its JSON API cannot be used:
  // apart, so failures of the API cannot open the circuit for this path too.
  api_register_pages: "discovery",
  bag_linked_data: "discovery",
  rce_linked_data: "discovery",
  dso_omgevingsdocumenten: "discovery",
  // The DSO search's own PDOK and bekendmakingen lookups, apart from the BAG and
  // bekendmakingen tools' circuits; as fresh as those tools' data.
  dso_locatieserver: "semi_live",
  dso_bekendmakingen: "semi_live",
  ruimtelijke_plannen: "discovery",
  data_politie: "static",
  cbs_iv3: "static",
  wetten_bwb: "static",
  cvdr: "static",
  bestuurlijke_gebieden: "static",
  brk_kadastrale_kaart: "semi_live",
  // BAG panden and verblijfsobjecten per bbox: the fast WFS and, apart, the slow
  // OGC API that alone holds the ended statuses (gesloopt, ingetrokken).
  bag_panden_wfs: "semi_live",
  bag_panden_ogc: "semi_live",
  bron_ongevallen: "static",
  nza_zorgbeeld: "live",
  overheidsorganisaties: "static",
  ovapi: "live",
  bro: "semi_live",
  ned: "live",
  ep_online: "semi_live",
  ns: "live",
  // Gehoord.de: transcripts of debates that may still be running (status "live").
  gehoord: "live",
  dnb: "static",
  tenderned: "semi_live",
  // Split from `tenderned` (rectified deadlines from the detail records), like
  // luchtmeetnet_lki: the same data, so the same freshness.
  tenderned_recheck: "semi_live",
  tuchtrecht: "static",
  samenwerkende_catalogi: "static",
  brp_gewaspercelen: "static",
  verkiezingsuitslagen: "static",
  eu_cellar: "static",
  lido: "semi_live",
  // A register organisations publish to themselves, a few entries a day: searched
  // like the API register and NGR catalogues.
  algoritmeregister: "discovery",
  // The WODC repository: a few reports a week, searched like a catalogue.
  wodc: "discovery",
  // TOOI organisation metadata (abbreviations, end dates) changes with reorganisations only.
  tooi_sparql: "static",
  // Publications of the Rekenkamer and SCP, via the same RSS platform as rijksoverheid.
  rekenkamer: "semi_live",
  scp: "semi_live",
  // EU Funding & Tenders Portal: statuses and deadlines change daily, and
  // work-programme updates add topics in batches.
  eu_funding: "semi_live",
  // RVO's open data catalogue of subsidy pages, searched like a register (the
  // source keeps the parsed catalogue itself); the public pages it reads for
  // status, period and budget are apart, so their failures cannot trip the API.
  rvo_subsidies: "discovery",
  rvo_subsidies_pages: "semi_live",
  // Call overviews and pages of nwo.nl (and its units) and zonmw.nl: statuses
  // and deadlines change daily; one connector per site.
  nwo_calls: "semi_live",
  zonmw_subsidies: "semi_live",
};

const FAILURE_THRESHOLD = 3;
const CIRCUIT_COOLDOWN_MS = 5 * 60 * 1000;
const MAX_CONCURRENT_PER_CONNECTOR = 3;
const QUEUE_TIMEOUT_MS = 30_000;
/** Requests that may wait for a slot of one connector; one more fails at once. */
const MAX_QUEUED_PER_CONNECTOR = 50;
const CACHE_MAX_ENTRIES = 1000;
/** Total size of the cached response bodies; the oldest go first past it. */
const CACHE_MAX_BYTES = 64 * 1024 * 1024;
/** A body larger than this is not cached at all: a few such would push out everything else. */
const CACHE_MAX_ENTRY_BYTES = 4 * 1024 * 1024;

interface QueueItem {
  resolve: (release: () => void) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface RuntimeState {
  lastSuccess?: string;
  lastFailure?: string;
  consecutiveFailures: number;
  totalCalls: number;
  totalFailures: number;
  totalResponseTimeMs: number;
  measuredCalls: number;
  cacheHits: number;

  circuitOpenUntil?: number;
  probeInFlight: boolean;

  inFlight: number;
  queue: QueueItem[];
}

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
  connector: string;
  /** Size counted against CACHE_MAX_BYTES (0 when the caller gives none). */
  bytes: number;
}

export interface ConnectorHealthSnapshot {
  last_success: string | null;
  last_failure: string | null;
  consecutive_failures: number;
  total_calls: number;
  total_failures: number;
  cache_hits: number;
  avg_response_time_ms: number;
  circuit_open: boolean;
  circuit_retry_after_s: number;
  in_flight: number;
  queue_depth: number;
}

const states = new Map<string, RuntimeState>();
const responseCache = new Map<string, CacheEntry<unknown>>();
let responseCacheBytes = 0;

function deleteCacheEntry(key: string): void {
  const entry = responseCache.get(key);
  if (!entry) return;
  responseCacheBytes -= entry.bytes;
  responseCache.delete(key);
}

function nowIso(): string {
  return new Date().toISOString();
}

function getState(connector: string): RuntimeState {
  const existing = states.get(connector);
  if (existing) return existing;

  const created: RuntimeState = {
    consecutiveFailures: 0,
    totalCalls: 0,
    totalFailures: 0,
    totalResponseTimeMs: 0,
    measuredCalls: 0,
    cacheHits: 0,
    probeInFlight: false,
    inFlight: 0,
    queue: [],
  };
  states.set(connector, created);
  return created;
}

export function inferConnectorName(endpointUrl: string): string {
  try {
    const url = new URL(endpointUrl);
    const host = url.hostname.toLowerCase();
    const path = url.pathname.toLowerCase();

    if (host.includes("cbs.nl")) return "cbs";
    if (host.includes("tweedekamer.nl")) return "tweede_kamer";
    if (host.includes("repository.overheid.nl") || host.includes("officielebekendmakingen.nl")) {
      return "officiele_bekendmakingen";
    }
    if (host.includes("rijksoverheid.nl")) return "rijksoverheid";
    if (host.includes("rijksbegroting.nl")) return "rijksbegroting";
    if (host.includes("onderwijsdata.duo.nl") || host.includes("onderwijsregistratie.nl")) {
      return "duo";
    }
    if (host.includes("developer.overheid.nl")) {
      return host === "api.developer.overheid.nl" ? "api_register" : "api_register_pages";
    }
    if (host.includes("knmi.nl")) return "knmi";
    if (host.includes("pdok.nl") || host.includes("kadaster.nl")) {
      if (host.includes("labs.kadaster.nl")) return "bag_linked_data";
      if (path.includes("/kadaster/ruimtelijke-plannen/")) return "ruimtelijke_plannen";
      if (path.includes("/rvo/brpgewaspercelen/")) return "brp_gewaspercelen";
      return "pdok_bag";
    }
    if (host.includes("tenderned.nl")) return "tenderned";
    if (host === "gehoord.de") return "gehoord";
    if (host.includes("verkiezingsuitslagen.nl")) return "verkiezingsuitslagen";
    if (host.includes("nationaalgeoregister.nl")) return "ngr";
    if (host === "openraadsinformatie.nl" || host === "openbesluitvorming.nl") return "ori";
    if (host.includes("ndw")) return "ndw";
    if (host.includes("rdw.nl")) return "rdw";
    if (host.includes("waterinfo.rws.nl") || host.includes("rijkswaterstaat")) {
      return "rws_waterdata";
    }
    if (host.includes("luchtmeetnet")) return "luchtmeetnet";
    if (host.includes("rechtspraak.nl")) return "rechtspraak";
    if (host.includes("rivm.nl")) return "rivm";
    if (host.includes("eurostat")) return "eurostat";
    if (host.includes("data.europa.eu")) return "data_europa";
    if (host.includes("cultureelerfgoed.nl")) return "rce_linked_data";
    if (host.includes("data.overheid.nl") || path.includes("/data/api/3/action")) {
      return "data_overheid";
    }
    if (host.includes("omgevingswet.overheid.nl")) return "dso_omgevingsdocumenten";
    if (host === "api.tech.ec.europa.eu" && path.startsWith("/search-api/")) return "eu_funding";
    if (host === "www.rvo.nl") return path.startsWith("/api/v1/opendata/") ? "rvo_subsidies" : "rvo_subsidies_pages";
    if (/^(?:www\.)?zonmw\.nl$/.test(host)) return "zonmw_subsidies";
    if (/^(?:www\.)?(?:nwo|regieorgaan-sia|nko|openscience)\.nl$/.test(host)) return "nwo_calls";

    return host || "unknown";
  } catch {
    return "unknown";
  }
}

export function getConnectorCategory(connector: string): ConnectorCategory {
  return CONNECTOR_CATEGORY[connector] ?? "other";
}

export function getConnectorCacheTtlMs(connector: string): number {
  return TTL_BY_CATEGORY_MS[getConnectorCategory(connector)];
}

export function markConnectorCall(connector: string): void {
  const state = getState(connector);
  state.totalCalls += 1;
}

export function markConnectorSuccess(connector: string, responseTimeMs: number): void {
  const state = getState(connector);
  state.lastSuccess = nowIso();
  state.consecutiveFailures = 0;
  state.circuitOpenUntil = undefined;
  state.probeInFlight = false;
  state.totalResponseTimeMs += Math.max(0, responseTimeMs);
  state.measuredCalls += 1;
}

/**
 * A cache hit served data without touching the upstream. It must NOT reset the
 * circuit breaker (a hit is no evidence upstream recovered) and must NOT pollute
 * the average response time (0ms cache reads would flatter the latency metric).
 * It only records that a cached response was served.
 */
export function markConnectorCacheHit(connector: string): void {
  const state = getState(connector);
  state.cacheHits += 1;
}

export function markConnectorFailure(
  connector: string,
  args: { countTowardCircuit: boolean; responseTimeMs?: number },
): void {
  const state = getState(connector);
  state.lastFailure = nowIso();
  state.totalFailures += 1;

  if (typeof args.responseTimeMs === "number") {
    state.totalResponseTimeMs += Math.max(0, args.responseTimeMs);
    state.measuredCalls += 1;
  }

  if (!args.countTowardCircuit) {
    if (state.probeInFlight) state.probeInFlight = false;
    return;
  }

  state.consecutiveFailures += 1;

  if (state.probeInFlight || state.consecutiveFailures >= FAILURE_THRESHOLD) {
    state.circuitOpenUntil = Date.now() + CIRCUIT_COOLDOWN_MS;
    state.probeInFlight = false;
  }
}

export function getCircuitDecision(connector: string):
  | { open: true; retryAfterS: number }
  | { open: false; probe: boolean } {
  const state = getState(connector);
  const now = Date.now();

  if (state.circuitOpenUntil && now < state.circuitOpenUntil) {
    const retryAfterS = Math.max(1, Math.ceil((state.circuitOpenUntil - now) / 1000));
    return { open: true, retryAfterS };
  }

  if (state.circuitOpenUntil && now >= state.circuitOpenUntil) {
    if (state.probeInFlight) {
      return { open: true, retryAfterS: 1 };
    }

    state.probeInFlight = true;
    return { open: false, probe: true };
  }

  return { open: false, probe: false };
}

/**
 * Whether the circuit is open now, without claiming the half-open probe: for a
 * request that already holds the probe and checks again before a retry.
 */
export function peekCircuitOpen(connector: string):
  | { open: true; retryAfterS: number }
  | { open: false } {
  const state = getState(connector);
  const now = Date.now();
  if (state.circuitOpenUntil && now < state.circuitOpenUntil) {
    return { open: true, retryAfterS: Math.max(1, Math.ceil((state.circuitOpenUntil - now) / 1000)) };
  }
  return { open: false };
}

/** Thrown by acquireConnectorSlot when MAX_QUEUED_PER_CONNECTOR requests already wait. */
export class ConnectorQueueFullError extends Error {
  constructor(connector: string) {
    super(`Request queue of connector '${connector}' is full (${MAX_QUEUED_PER_CONNECTOR} waiting)`);
    this.name = "ConnectorQueueFullError";
  }
}

function releaseConnectorSlot(connector: string): void {
  const state = getState(connector);
  state.inFlight = Math.max(0, state.inFlight - 1);

  const next = state.queue.shift();
  if (!next) return;

  clearTimeout(next.timer);
  state.inFlight += 1;
  next.resolve(() => releaseConnectorSlot(connector));
}

export async function acquireConnectorSlot(
  connector: string,
  timeoutMs = QUEUE_TIMEOUT_MS,
): Promise<() => void> {
  const state = getState(connector);

  if (state.inFlight < MAX_CONCURRENT_PER_CONNECTOR) {
    state.inFlight += 1;
    return () => releaseConnectorSlot(connector);
  }

  if (state.queue.length >= MAX_QUEUED_PER_CONNECTOR) throw new ConnectorQueueFullError(connector);

  return await new Promise<() => void>((resolve, reject) => {
    const timer = setTimeout(() => {
      const idx = state.queue.findIndex((q) => q.timer === timer);
      if (idx >= 0) state.queue.splice(idx, 1);
      reject(new Error(`Queue timeout after ${timeoutMs}ms`));
    }, timeoutMs);

    state.queue.push({
      timer,
      resolve,
      reject,
    });
  });
}

const CACHE_SWEEP_INTERVAL = 64;
let cacheOpsSinceSweep = 0;

/**
 * Amortized full sweep of expired entries. Per-key TTL is already enforced in
 * getHttpCache, so this only needs to run occasionally to reclaim keys that are
 * never looked up again — running a full O(n) scan on every get/set is wasteful.
 */
function evictExpiredCacheEntries(force = false): void {
  cacheOpsSinceSweep += 1;
  if (!force && cacheOpsSinceSweep < CACHE_SWEEP_INTERVAL) return;
  cacheOpsSinceSweep = 0;

  const now = Date.now();
  for (const [key, entry] of responseCache.entries()) {
    if (now > entry.expiresAt) deleteCacheEntry(key);
  }
}

function enforceCacheCap(): void {
  while (responseCache.size > CACHE_MAX_ENTRIES || responseCacheBytes > CACHE_MAX_BYTES) {
    const oldest = responseCache.keys().next().value as string | undefined;
    if (!oldest) break;
    deleteCacheEntry(oldest);
  }
}

export function makeHttpCacheKey(args: {
  connector: string;
  method: string;
  url: string;
  body?: unknown;
}): string {
  const hash = createHash("sha256");
  hash.update(JSON.stringify(args));
  return hash.digest("hex");
}

export function getHttpCache<T>(key: string):
  | { value: T; ttlRemainingS: number; connector: string }
  | undefined {
  evictExpiredCacheEntries();

  const entry = responseCache.get(key);
  if (!entry) return undefined;

  const ttlRemainingS = Math.max(0, Math.ceil((entry.expiresAt - Date.now()) / 1000));
  if (ttlRemainingS <= 0) {
    deleteCacheEntry(key);
    return undefined;
  }

  // Basic LRU behavior: refresh insertion order on hit.
  responseCache.delete(key);
  responseCache.set(key, entry);

  return {
    value: entry.value as T,
    ttlRemainingS,
    connector: entry.connector,
  };
}

/**
 * Cache a value for ttlMs. sizeBytes (the response body's size) counts against the
 * cache's byte budget; a value larger than CACHE_MAX_ENTRY_BYTES is not cached.
 */
export function setHttpCache<T>(
  key: string,
  value: T,
  ttlMs: number,
  connector: string,
  sizeBytes = 0,
): void {
  if (ttlMs <= 0) return;
  evictExpiredCacheEntries();
  deleteCacheEntry(key);
  if (sizeBytes > CACHE_MAX_ENTRY_BYTES) return;
  responseCache.set(key, {
    value,
    expiresAt: Date.now() + ttlMs,
    connector,
    bytes: sizeBytes,
  });
  responseCacheBytes += sizeBytes;
  enforceCacheCap();
}

/** Entries and counted bytes in the response cache (for tests and diagnostics). */
export function getHttpCacheStats(): { entries: number; bytes: number } {
  return { entries: responseCache.size, bytes: responseCacheBytes };
}

/**
 * Drop every cached HTTP response. Intended for test isolation: the response
 * cache is a module-level singleton keyed by connector+method+url+body, so a
 * test whose fetch mock returns one payload can otherwise be served a *previous*
 * test's payload (and skip the mocked fetch entirely) when both issue the same
 * request. Call this in beforeEach to guarantee each test starts from cold.
 */
export function clearHttpCache(): void {
  responseCache.clear();
  responseCacheBytes = 0;
}

export function getConnectorHealth(connector: string): ConnectorHealthSnapshot {
  const state = getState(connector);
  const avg = state.measuredCalls
    ? Number((state.totalResponseTimeMs / state.measuredCalls).toFixed(2))
    : 0;
  const circuitRetryAfterS = state.circuitOpenUntil
    ? Math.max(0, Math.ceil((state.circuitOpenUntil - Date.now()) / 1000))
    : 0;

  return {
    last_success: state.lastSuccess ?? null,
    last_failure: state.lastFailure ?? null,
    consecutive_failures: state.consecutiveFailures,
    total_calls: state.totalCalls,
    total_failures: state.totalFailures,
    cache_hits: state.cacheHits,
    avg_response_time_ms: avg,
    circuit_open: circuitRetryAfterS > 0,
    circuit_retry_after_s: circuitRetryAfterS,
    in_flight: state.inFlight,
    queue_depth: state.queue.length,
  };
}

export function getAllConnectorHealth(): Record<string, ConnectorHealthSnapshot> {
  const result: Record<string, ConnectorHealthSnapshot> = {};
  for (const key of states.keys()) {
    result[key] = getConnectorHealth(key);
  }
  return result;
}
