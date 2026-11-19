import type { AppConfig } from "../types.js";
import { getJson, SourceRequestError } from "../utils/http.js";
import { InvalidInputError } from "../utils/response.js";
import { placeKey, placeKeys } from "../utils/place-aliases.js";

/**
 * Open Raadsinformatie (ORI), since 2026 the OpenBesluitvorming platform of
 * VNG Realisatie, Open State and Ontola, at openraadsinformatie.nl (also
 * served as openbesluitvorming.nl). A public JSON API without a key, documented
 * at /docs/api (source: /API.md):
 *
 *   GET /api/search?query&organization&entityType&sort&dateFrom&dateTo&offset&limit
 *   GET /api/entities/{entityId}   a document's text (markdownText); a meeting's
 *                                  agenda, motions and recordings; a motion's outcome and votes
 *   GET /api/sources               the organisations: key, label, organizationType, implemented
 *
 * The old Elasticsearch API (api.openraadsinformatie.nl/v1/elastic) is gone;
 * its numeric record ids have no counterpart in the new ids.
 *
 * Facts the code relies on (checked live, November 2026):
 *   - an entity id is `<type>:<supplier>:<gemeente|provincie|waterschap>:<source>:<id>`,
 *     e.g. `document:notubiz:gemeente:delft:17299426`;
 *   - `query` is free text: punctuation is stripped and the words are ANDed;
 *     "..." is a phrase. There is no OR, NOT, prefix search or any-word mode,
 *     and a proximity phrase (`"a b"~3`) is an HTTP 400;
 *   - `organization` takes one case-sensitive source key (an unknown key is a
 *     400); there is no filter on the kind of organisation, and an unknown
 *     parameter is ignored when a query is given;
 *   - `sortDate` (for a document the meeting that discussed it last) is what
 *     dateFrom/dateTo and the date sorts use; it can lie in the future;
 *   - `limit` is at most 100; `totalCount` is an estimate when `totalIsApproximate`;
 *   - a document's markdownText is one text without page boundaries;
 *   - the API allows 60 requests per minute per client.
 */

export type OriLayer = "gemeente" | "provincie" | "waterschap";
const LAYERS: readonly OriLayer[] = ["gemeente", "provincie", "waterschap"];

export const ORI_ORIGIN = "https://openraadsinformatie.nl";
export const ORI_SEARCH_ENDPOINT = `${ORI_ORIGIN}/api/search`;
const ORI_SOURCES_ENDPOINT = `${ORI_ORIGIN}/api/sources`;
const ORI_ENTITY_ENDPOINT = `${ORI_ORIGIN}/api/entities`;
const CONNECTOR = "ori";
const SEARCH_TIMEOUT_MS = 20_000;
const DOCUMENT_TIMEOUT_MS = 20_000;
const SOURCES_TIMEOUT_MS = 10_000;
/** The organisation list changes when ORI adds a source: a day is fresh enough. */
const SOURCES_TTL_MS = 24 * 60 * 60 * 1000;
/** After a failed load of the list, the next search tries again after this long. */
const SOURCES_RETRY_MS = 2 * 60 * 1000;
/** /api/search answers at most this many results per request. */
export const ORI_API_MAX_LIMIT = 100;

/** An entity id from ori_search's data.id: `<type>:<rest>`, letters, digits and `_ . ~ : -` only. */
export const ORI_ENTITY_ID_RE = /^[a-z][a-z_]{1,29}:[A-Za-z0-9][A-Za-z0-9_.~:-]{2,299}$/;
export const ORI_TEXT_DEFAULT_CHARS = 12_000;
export const ORI_TEXT_MAX_CHARS = 50_000;
/** Agenda items and motions of a meeting that ori_document_get lists. */
const MAX_AGENDA_ITEMS = 80;
const MAX_MOTIONS = 50;

/* ------------------------------------------------------------------ */
/*  Shapes                                                             */
/* ------------------------------------------------------------------ */

export interface OriSourceEntry {
  key: string;
  label: string;
  organizationType?: string;
  supplier?: string;
  implemented?: boolean;
  isAggregate?: boolean;
}

interface SearchHit {
  entityId?: unknown;
  entityType?: unknown;
  entityTypeLabel?: unknown;
  organization?: unknown;
  date?: unknown;
  sortDate?: unknown;
  title?: unknown;
  summary?: unknown;
  downloadUrl?: unknown;
  matchedPage?: unknown;
  pageCount?: unknown;
}

interface SearchResponse {
  results?: SearchHit[];
  totalCount?: number;
  totalIsApproximate?: boolean;
  reachableCount?: number;
  hasMore?: boolean;
}

interface EntityDocumentRef {
  id?: unknown;
  name?: unknown;
}

/** An agenda item; Notubiz nests sub-items ("4.1" under "4.") in agenda_items. */
interface AgendaEntry {
  number?: unknown;
  title?: unknown;
  documents?: EntityDocumentRef[];
  agenda_items?: AgendaEntry[];
}

/** The agenda as one list, sub-items after their parent. */
function flattenAgenda(entries: unknown, depth = 0): AgendaEntry[] {
  if (!Array.isArray(entries) || depth > 4) return [];
  return (entries as AgendaEntry[]).flatMap((a) => [a, ...flattenAgenda(a?.agenda_items, depth + 1)]);
}

interface Entity {
  entityId?: unknown;
  entityType?: unknown;
  entityTypeLabel?: unknown;
  title?: unknown;
  organization?: unknown;
  date?: unknown;
  sortDate?: unknown;
  dateModifiedIso?: unknown;
  markdownText?: unknown;
  downloadUrl?: unknown;
  pdfUrl?: unknown;
  pdfEntityId?: unknown;
  contentType?: unknown;
  meetingId?: unknown;
  sourceUrl?: unknown;
  agenda?: AgendaEntry[];
  motions?: Array<{ id?: unknown; name?: unknown; result?: unknown; tally?: unknown; attachment_id?: unknown }>;
  recordings?: Array<{ transcript_kind?: unknown; segments?: unknown[] }>;
  motion?: {
    name?: unknown;
    motion_type?: unknown;
    status?: unknown;
    result?: unknown;
    tally?: unknown;
    votes?: Array<{ option?: unknown; group_name?: unknown }>;
  };
}

/** One ORI record as ori_search and ori_document_get return it. */
export interface OriItem {
  id?: string;
  title?: string;
  type?: string;
  organization?: string;
  publishedAt?: string;
  url?: string;
  [key: string]: unknown;
}

export interface OriSearchArgs {
  query: string;
  rows: number;
  sort?: "relevance" | "date_newest";
  bestuurslaag?: string;
  gemeente?: string;
  /** YYYY-MM-DD, inclusive. */
  date_from?: string;
  /** YYYY-MM-DD, inclusive. */
  date_to?: string;
  /** Only "all" exists on the platform; "any" is reported. */
  match?: "all" | "any";
}

export interface OriSearchResult {
  items: OriItem[];
  /** ORI's totalCount; null when a bestuurslaag filter ran over one page of hits. */
  total: number | null;
  /** True when ORI estimated the total. */
  total_is_approximate?: boolean;
  /** Organisation the search was scoped to, for the summary. */
  scope_label?: string;
  /** True when the name matched no ORI organisation: nothing was searched. */
  no_index?: boolean;
  endpoint: string;
  params: Record<string, string>;
  access_note?: string;
}

export interface OriDocumentArgs {
  entity_id: string;
  max_chars?: number;
  zoekterm?: string;
  /** Character position to start the text at (next_offset of an earlier call). */
  offset?: number;
  /** Not supported any more (no page boundaries); reported. */
  pagina?: string | number;
}

export interface OriDocumentResult {
  /** Undefined when ORI has no such entity (see not_found and access_note). */
  item?: OriItem;
  not_found?: "entity" | "removed";
  endpoint: string;
  params: Record<string, string>;
  access_note?: string;
}

/* ------------------------------------------------------------------ */
/*  Helpers                                                            */
/* ------------------------------------------------------------------ */

function str(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * An absolute http(s) link as a valid URL: ORI's file links carry the file
 * name with raw spaces ("…/Rapport Rekenkamer - Parkeerbeleid Delft.pdf"),
 * which the URL parser escapes without touching escapes already there.
 */
function linkOf(value: unknown): string {
  const raw = str(value);
  if (!raw) return "";
  try {
    const url = new URL(raw);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : "";
  } catch {
    return "";
  }
}

function num(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** The object without its undefined and empty-string values. */
function compact<T extends Record<string, unknown>>(obj: T): T {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined && v !== "")) as T;
}

/** Request or provenance parameters without the unset ones. */
function stringParams(obj: Record<string, string | undefined>): Record<string, string> {
  return compact(obj) as Record<string, string>;
}

/** The supplier and kind of organisation an entity id names. */
export function parseEntityId(id: string): { type: string; supplier: string; layer?: OriLayer; source: string } | undefined {
  const parts = id.split(":");
  if (parts.length < 5) return undefined;
  const layer = LAYERS.find((l) => l === parts[2]);
  return { type: parts[0], supplier: parts[1], ...(layer ? { layer } : {}), source: parts[3] };
}

/** The entity on the ORI website (the site's own `?view=` link). */
export function oriPageUrl(entityId: string): string {
  return `${ORI_ORIGIN}/?view=${encodeURIComponent(entityId)}`;
}

/** Today in the Netherlands as YYYY-MM-DD. */
function todayNl(now: number): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Amsterdam" }).format(new Date(now));
}

/** True when a timestamp falls on a later Dutch calendar day than today. */
function isAfterToday(iso: string, now: number): boolean {
  const t = Date.parse(iso);
  return !Number.isNaN(t) && todayNl(t) > todayNl(now);
}

const SYSTEM_NAMES: Record<string, string> = {
  ibabs: "iBabs",
  notubiz: "Notubiz",
  parlaeus: "Parlaeus",
  gemeenteoplossingen: "GemeenteOplossingen",
};

export function parseBestuurslaag(value: string | undefined): { layer?: OriLayer; unrecognised?: string } {
  const v = value?.trim().toLowerCase();
  if (!v) return {};
  const layer = LAYERS.find((l) => v === l || v === `${l}en` || (l === "gemeente" && v === "gemeenten") || (l === "provincie" && v === "provincies") || (l === "waterschap" && v === "waterschappen"));
  return layer ? { layer } : { unrecognised: value?.trim() };
}

/* ------------------------------------------------------------------ */
/*  Query                                                              */
/* ------------------------------------------------------------------ */

/**
 * True when the caller wrote search syntax: quotes, uppercase AND/OR/NOT,
 * `*`, or a `-` in front of a word. The tool's query rewriter lowercases and
 * strips symbols, which would lose a phrase and hide an operator; such a
 * query is passed on as typed and read by prepareOriQuery.
 */
export function hasOriQuerySyntax(query: string): boolean {
  return /(^|\s)(AND|OR|NOT)(?=\s|$)|["*]|(^|\s)-(?=[\p{L}\p{N}"])/u.test(query);
}

/**
 * The query as OpenBesluitvorming reads it: words that must all occur, and
 * "phrases". What the old ORI read as syntax and the platform does not is
 * taken out and named in `notes`, so the search does not quietly answer
 * another question: AND (the words are ANDed anyway), OR (all words are then
 * required), NOT/-term (the excluded word is left out rather than required),
 * a trailing * (searched as the word itself) and a proximity `~N` (a 400).
 */
export function prepareOriQuery(raw: string): { query: string; notes: string[] } {
  const notes: string[] = [];
  let q = raw.trim();
  if ((q.match(/"/g) ?? []).length % 2 === 1) q = q.replace(/"/g, " ");
  if (/"\s*~\s*\d*/.test(q)) {
    q = q.replace(/"\s*~\s*\d*/g, '"');
    notes.push("Nabijheid (\"…\"~N) kent ORI niet; de woordgroep is letterlijk gezocht.");
  }
  const tokens = q.match(/"[^"]*"|\S+/g) ?? [];
  const out: string[] = [];
  const excluded: string[] = [];
  let usedOr = false;
  let usedPrefix = false;
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token === "AND" || token === "&&") continue;
    if (token === "OR" || token === "||") {
      usedOr = true;
      continue;
    }
    if (token === "NOT") {
      if (tokens[i + 1]) excluded.push(tokens[i + 1]);
      i += 1;
      continue;
    }
    if (/^-[\p{L}\p{N}"]/u.test(token)) {
      excluded.push(token.slice(1));
      continue;
    }
    if (!token.startsWith('"') && token.includes("*")) {
      usedPrefix = true;
      const word = token.replace(/\*/g, "");
      if (word) out.push(word);
      continue;
    }
    out.push(token);
  }
  if (usedOr) notes.push("OR kent ORI niet: alle woorden moesten voorkomen. Zoek per alternatief apart voor meer treffers.");
  if (excluded.length) notes.push(`Uitsluiten (NOT of -woord) kent ORI niet; ${excluded.map((w) => `'${w}'`).join(", ")} is uit de zoekterm weggelaten, niet uitgesloten.`);
  if (usedPrefix) notes.push("Zoeken op woorddeel (woord*) kent ORI niet; het woord is als geheel gezocht.");
  return { query: out.join(" ").replace(/\s+/g, " ").trim(), notes };
}

/* ------------------------------------------------------------------ */
/*  Organisations                                                      */
/* ------------------------------------------------------------------ */

/** A kind word in front of a name, with an optional "van (de)": "Provincie Noord-Holland", "Hoogheemraadschap van Delfland". */
const TYPE_WORD_RE = /^(gemeente|provincie|waterschap|hoogheemraadschap|wetterskip)\s+(?:van\s+(?:de\s+)?)?/;

function layerOfTypeWord(word: string): OriLayer {
  return word === "gemeente" ? "gemeente" : word === "provincie" ? "provincie" : "waterschap";
}

function nameKeys(source: OriSourceEntry): Set<string> {
  const keys = new Set<string>();
  for (const raw of [source.label, source.key.replace(/[_-]+/g, " ")]) {
    const key = placeKey(raw);
    if (!key) continue;
    keys.add(key);
    keys.add(key.replace(TYPE_WORD_RE, ""));
  }
  return keys;
}

/** The organisation as people name it: "Gemeente Delft", "Provincie Noord Holland", "Hoogheemraadschap Van Delfland". */
export function organisationName(source: OriSourceEntry): string {
  if (/^(gemeente|provincie|waterschap|hoogheemraadschap|wetterskip)\b/i.test(source.label)) return source.label;
  if (source.organizationType === "gemeente") return `Gemeente ${source.label}`;
  if (source.organizationType === "provincie") return `Provincie ${source.label}`;
  if (source.organizationType === "waterschap") return `Waterschap ${source.label}`;
  return source.label;
}

export interface OriScopeResolution {
  entry?: OriSourceEntry;
  /** Other organisations with the same name (another kind), when no kind was given. */
  alternatives: OriSourceEntry[];
  /** Names that contain the input or that it contains, when nothing matched. */
  suggestions: OriSourceEntry[];
  /** The kind the input or bestuurslaag asked for. */
  layer?: OriLayer;
}

/**
 * A name ("Delft", "Den Haag", "'s-Hertogenbosch", "Provincie Noord-Holland",
 * "Hoogheemraadschap van Delfland", "den_haag") to ORI's source key, matched
 * on the label and the key with case, accents, punctuation and a kind word
 * ignored, and with the place aliases of utils/place-aliases. A name several
 * kinds share ("Utrecht", "Groningen", "Limburg") resolves to the gemeente,
 * then the provincie, unless a kind was given.
 */
export function resolveOriOrganization(sources: OriSourceEntry[], input: string, layer?: OriLayer): OriScopeResolution {
  const folded = placeKey(input);
  const typeWord = TYPE_WORD_RE.exec(folded)?.[1];
  const wanted = layer ?? (typeWord ? layerOfTypeWord(typeWord) : undefined);
  const inputKeys = new Set([folded, ...placeKeys(folded.replace(TYPE_WORD_RE, ""))].filter(Boolean));
  const candidates = sources.filter((s) => !s.isAggregate && s.key);
  const matches = candidates
    .filter((s) => [...nameKeys(s)].some((k) => inputKeys.has(k)))
    .sort((a, b) => rank(a) - rank(b));
  const ofKind = wanted ? matches.filter((s) => s.organizationType === wanted) : matches;
  if (ofKind.length) {
    return { entry: ofKind[0], alternatives: wanted ? [] : ofKind.slice(1), suggestions: [], ...(wanted ? { layer: wanted } : {}) };
  }
  const bare = folded.replace(TYPE_WORD_RE, "");
  const suggestions = bare.length >= 3
    ? candidates.filter((s) => [...nameKeys(s)].some((k) => k.includes(bare) || (k.length >= 4 && bare.includes(k)))).sort((a, b) => rank(a) - rank(b))
    : [];
  return { alternatives: matches, suggestions: suggestions.filter((s) => !matches.includes(s)), ...(wanted ? { layer: wanted } : {}) };
}

function rank(source: OriSourceEntry): number {
  const kind = LAYERS.indexOf(source.organizationType as OriLayer);
  return (kind < 0 ? LAYERS.length : kind) * 2 + (source.implemented === false ? 1 : 0);
}

function listNames(entries: OriSourceEntry[], max = 8): string {
  const names = entries.slice(0, max).map(organisationName);
  return entries.length > max ? `${names.join(", ")} en ${entries.length - max} meer` : names.join(", ");
}

/* ------------------------------------------------------------------ */
/*  Records                                                            */
/* ------------------------------------------------------------------ */

/** A search result as an ORI record. */
export function toOriItem(hit: SearchHit, now = Date.now()): OriItem {
  const id = str(hit.entityId);
  const parsed = id ? parseEntityId(id) : undefined;
  const sortDate = str(hit.sortDate);
  const pageUrl = id ? oriPageUrl(id) : undefined;
  const download = linkOf(hit.downloadUrl);
  return compact({
    id,
    title: str(hit.title),
    type: str(hit.entityType),
    type_label: str(hit.entityTypeLabel),
    organization: str(hit.organization),
    organization_type: parsed?.layer,
    source_system: parsed ? SYSTEM_NAMES[parsed.supplier] ?? parsed.supplier : undefined,
    publishedAt: sortDate,
    date_label: str(hit.date),
    future_date: isAfterToday(sortDate, now) ? true : undefined,
    url: download || pageUrl,
    page_url: pageUrl,
    download_url: download,
    matched_page: num(hit.matchedPage),
    page_count: num(hit.pageCount),
    snippet: str(hit.summary),
  });
}

/** Lowercase, accents off, whitespace collapsed: what a zoekterm is matched against. */
function matchKey(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ");
}

function countOccurrences(haystack: string, needle: string): number {
  let count = 0;
  for (let at = haystack.indexOf(needle); at !== -1; at = haystack.indexOf(needle, at + needle.length)) count += 1;
  return count;
}

/** Paragraphs on either side of a hit that go along as context. */
const PASSAGE_CONTEXT = 2;

/**
 * The passages of a text that hold the zoekterm, case and accents ignored: each
 * paragraph with the term and PASSAGE_CONTEXT paragraphs around it, adjoining
 * passages merged. The whole term first; when no paragraph holds it as
 * written, paragraphs holding every word of it (`allWords`), since PDF text
 * breaks phrases over lines and columns.
 */
export function passagesWithTerm(text: string, term: string): { passages: string[]; hits: number; allWords: boolean } {
  const phrase = matchKey(term).trim();
  const paragraphs = text.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  if (!phrase || !paragraphs.length) return { passages: [], hits: 0, allWords: false };
  const keys = paragraphs.map(matchKey);
  let allWords = false;
  let hitIndexes = keys.flatMap((k, i) => (k.includes(phrase) ? [i] : []));
  let hits = hitIndexes.reduce((n, i) => n + countOccurrences(keys[i], phrase), 0);
  if (!hitIndexes.length) {
    const words = phrase.split(" ").filter(Boolean);
    if (words.length < 2) return { passages: [], hits: 0, allWords: false };
    hitIndexes = keys.flatMap((k, i) => (words.every((w) => k.includes(w)) ? [i] : []));
    hits = hitIndexes.length;
    allWords = true;
  }
  const ranges: Array<{ from: number; to: number }> = [];
  for (const i of hitIndexes) {
    const from = Math.max(0, i - PASSAGE_CONTEXT);
    const to = Math.min(paragraphs.length - 1, i + PASSAGE_CONTEXT);
    const last = ranges[ranges.length - 1];
    if (last && from <= last.to + 1) last.to = Math.max(last.to, to);
    else ranges.push({ from, to });
  }
  return { passages: ranges.map((r) => paragraphs.slice(r.from, r.to + 1).join("\n\n")), hits, allWords };
}

/** Votes of a motion per party: { "VVD": { voor: 3, tegen: 0 } }. */
function votesByParty(votes: Array<{ option?: unknown; group_name?: unknown }>): Record<string, { voor: number; tegen: number }> {
  const out: Record<string, { voor: number; tegen: number }> = {};
  for (const v of votes) {
    const party = str(v.group_name) || "onbekend";
    const option = str(v.option).toLowerCase();
    if (option !== "voor" && option !== "tegen") continue;
    out[party] ??= { voor: 0, tegen: 0 };
    out[party][option] += 1;
  }
  return out;
}

/* ------------------------------------------------------------------ */
/*  Failure hints                                                      */
/* ------------------------------------------------------------------ */

/** Hint for an ORI search that failed, so the error says what to change. */
export function oriFailureHint(error: unknown): string | undefined {
  if (!(error instanceof SourceRequestError)) return undefined;
  if (error.code === "timeout") {
    return "ORI reageerde niet binnen 20 seconden. Dit is een storing of overbelasting bij ORI, geen leeg resultaat: probeer het opnieuw of beperk met 'gemeente' of 'date_from'.";
  }
  if (error.code === "rate_limited") {
    return "ORI staat 60 verzoeken per minuut toe en die zijn op. Dit is geen leeg resultaat: probeer het over een minuut opnieuw.";
  }
  if (error.status === 503) {
    return "ORI had geen ruimte voor nog een zoekopdracht met een woordgroep (\"…\"). Dit is geen leeg resultaat: probeer het zo opnieuw, of zoek dezelfde woorden zonder aanhalingstekens.";
  }
  if (error.status === 504) {
    return "De zoekopdracht duurde ORI te lang. Dit is geen leeg resultaat: gebruik minder of specifiekere woorden (zeker in een woordgroep), of beperk met 'gemeente' of een periode.";
  }
  if (error.code === "http_error" && error.status === 400) {
    return "ORI weigerde de zoekopdracht (HTTP 400). Vereenvoudig de zoekterm.";
  }
  return "De ORI-zoekopdracht is mislukt; dit is geen leeg resultaat. Probeer het later opnieuw.";
}

/** Hint for a failed ori_document_get: a failure, not a missing document. */
export function oriDocumentFailureHint(error: unknown): string {
  if (error instanceof SourceRequestError && error.code === "timeout") {
    return "ORI reageerde niet binnen 20 seconden. Dit is een storing of overbelasting bij ORI, niet een ontbrekend document: probeer het opnieuw.";
  }
  if (error instanceof SourceRequestError && error.code === "rate_limited") {
    return "ORI staat 60 verzoeken per minuut toe en die zijn op; probeer het over een minuut opnieuw.";
  }
  return "Het ophalen bij ORI is mislukt; dit zegt niet dat het document niet bestaat of geen tekst heeft. Probeer het later opnieuw of open de link uit ori_search.";
}

/* ------------------------------------------------------------------ */
/*  Source                                                             */
/* ------------------------------------------------------------------ */

export class OriSource {
  private sources?: { value: OriSourceEntry[]; expiresAt: number };
  private sourcesRetryAt = 0;

  // The config is not needed (no key, fixed endpoints); the signature matches the other sources.
  constructor(_config?: AppConfig) {}

  /** hasOriQuerySyntax, reachable for the tool layer through the class. */
  static hasQuerySyntax(query: string): boolean {
    return hasOriQuerySyntax(query);
  }

  async search(args: OriSearchArgs): Promise<OriSearchResult> {
    const now = Date.now();
    const notes: string[] = [];
    const gemeente = args.gemeente?.trim() || undefined;
    const wantDateSort = args.sort === "date_newest";
    const prepared = prepareOriQuery(args.query);
    const query = prepared.query;
    notes.push(...prepared.notes);

    if (args.date_from && args.date_to && args.date_from > args.date_to) {
      return {
        items: [],
        total: 0,
        endpoint: ORI_SEARCH_ENDPOINT,
        params: { query, date_from: args.date_from, date_to: args.date_to },
        access_note: `date_from (${args.date_from}) ligt na date_to (${args.date_to}); er is niet gezocht.`,
      };
    }
    if (!query && !gemeente) {
      throw new InvalidInputError(
        args.query.trim() ? `Na het weglaten van wat ORI niet kent, blijft van '${args.query.trim()}' geen zoekterm over.` : "Geef een zoekterm of een gemeente.",
        "ORI zoekt op woorden (alle moeten voorkomen) en \"woordgroepen\"; met alleen 'gemeente' bladert het door de stukken van die organisatie.",
      );
    }

    const { layer, unrecognised } = parseBestuurslaag(args.bestuurslaag);
    if (unrecognised) notes.push(`bestuurslaag '${unrecognised}' is niet toegepast: ORI kent alleen 'gemeente', 'provincie' en 'waterschap'.`);
    if (args.match === "any") {
      notes.push("match='any' kent ORI niet meer: alle woorden moesten voorkomen. Zoek met minder woorden of per woord apart voor meer treffers.");
    }

    // --- scope ------------------------------------------------------
    let organization: OriSourceEntry | undefined;
    if (gemeente) {
      const scope = resolveOriOrganization(await this.loadSources(), gemeente, layer);
      if (!scope.entry) {
        const layerText = scope.layer ? `${scope.layer} ` : "";
        const otherLayer = scope.alternatives.length ? ` Wel gevonden als ${listNames(scope.alternatives)} (kies die met bestuurslaag).` : "";
        const similar = scope.suggestions.length ? ` Vergelijkbare namen in ORI: ${listNames(scope.suggestions)}.` : "";
        return {
          items: [],
          total: null,
          no_index: true,
          scope_label: gemeente,
          endpoint: ORI_SOURCES_ENDPOINT,
          params: { query, gemeente, ...(scope.layer ? { bestuurslaag: scope.layer } : {}) },
          access_note: [
            ...notes,
            `ORI heeft geen bron voor ${layerText}'${gemeente}', dus er is niet gezocht. Niet elke gemeente, provincie of waterschap levert aan Open Raadsinformatie; dit zegt niets over wat de organisatie zelf publiceert.${otherLayer}${similar}`,
          ].join(" "),
        };
      }
      organization = scope.entry;
      if (scope.alternatives.length) {
        notes.push(`'${gemeente}' is gezocht als ${organisationName(organization)}; ORI heeft ook ${listNames(scope.alternatives)} (kies die met bestuurslaag).`);
      }
      if (organization.implemented === false) {
        notes.push(`ORI haalt bij ${organisationName(organization)} (nog) geen stukken op; er zijn er mogelijk geen of weinig.`);
      }
    }
    // The platform has no filter on the kind of organisation: without a named
    // organisation the kind is read from the entity ids of one full page.
    const layerFilter = layer && !organization ? layer : undefined;
    const rows = Math.min(args.rows, ORI_API_MAX_LIMIT);
    if (args.rows > ORI_API_MAX_LIMIT) notes.push(`ORI geeft hoogstens ${ORI_API_MAX_LIMIT} resultaten per zoekopdracht; rows is ${ORI_API_MAX_LIMIT} geworden.`);
    const limit = layerFilter ? ORI_API_MAX_LIMIT : rows;
    const sort = wantDateSort ? "date_desc" : "relevance";
    const dateTo = args.date_to ?? (wantDateSort ? todayNl(now) : undefined);
    const request = stringParams({
      query,
      organization: organization?.key,
      sort,
      dateFrom: args.date_from,
      dateTo,
      limit: String(limit),
    });

    const { data, meta } = await getJson<SearchResponse>(ORI_SEARCH_ENDPOINT, {
      connector: CONNECTOR,
      timeoutMs: SEARCH_TIMEOUT_MS,
      retries: 1,
      query: request,
    });

    let items = (Array.isArray(data.results) ? data.results : []).map((hit) => toOriItem(hit, now)).filter((x) => x.id || x.title);
    let total: number | null = typeof data.totalCount === "number" ? data.totalCount : null;
    const approximate = data.totalIsApproximate === true;
    if (layerFilter) {
      const read = items.length;
      items = items.filter((x) => x.organization_type === layerFilter);
      total = null;
      const plural = layerFilter === "gemeente" ? "gemeenten" : layerFilter === "provincie" ? "provincies" : "waterschappen";
      notes.push(
        `ORI kan niet op bestuurslaag filteren: van de eerste ${read} treffers zijn de ${items.length} van ${plural} genomen, dus er kunnen er meer zijn. Kies met 'gemeente' één provincie of waterschap voor al zijn stukken.`,
      );
    }
    items = items.slice(0, rows);

    if (total !== null && approximate) notes.push(`Het totaal (${total}) is een schatting van ORI.`);
    if (wantDateSort) {
      notes.push(
        `Gesorteerd op vergaderdatum (de vergadering die het stuk het laatst besprak; bij een registerstuk de registratiedatum), niet op publicatiedatum.${args.date_to ? "" : " Stukken met een datum na vandaag (geplande vergaderingen, foutieve datums) zijn weggelaten; geef date_to op om ze mee te nemen."}`,
      );
    } else if (args.date_from || args.date_to) {
      notes.push("Het datumfilter werkt op de vergaderdatum, niet op de publicatiedatum; stukken zonder datum vallen erbuiten.");
    }
    if (items.some((x) => x.future_date)) {
      notes.push("Records met future_date hebben een datum na vandaag (geplande vergadering of foutieve datum).");
    }
    if (!items.length) {
      const hints: string[] = [];
      if (query.split(/\s+/).length > 1) hints.push("minder woorden");
      if (args.date_from || args.date_to) hints.push("een ruimer datumbereik");
      const scope = organization ? ` in ${organisationName(organization)}` : "";
      notes.push(`Geen ORI-resultaten voor '${query}'${scope}${hints.length ? `; probeer ${hints.join(" of ")}` : ""}.`);
    }

    const params = stringParams({
      ...request,
      limit: String(rows),
      match: "all",
      gemeente,
      bestuurslaag: organization?.organizationType ?? layer,
    });
    return {
      items,
      total,
      ...(total !== null && approximate ? { total_is_approximate: true } : {}),
      ...(organization ? { scope_label: organisationName(organization) } : layerFilter ? { scope_label: `alle ${layerFilter === "gemeente" ? "gemeenten" : layerFilter === "provincie" ? "provincies" : "waterschappen"}` } : {}),
      endpoint: meta.url,
      params,
      ...(notes.length ? { access_note: notes.join(" ") } : {}),
    };
  }

  /**
   * One ORI entity, for ori_document_get: GET /api/entities/{id}. A document
   * comes with its text (ORI's markdownText, one text without page
   * boundaries): the whole, from `offset`, or only the passages holding a
   * zoekterm, capped at max_chars. A meeting lists its agenda with the
   * documents per item and its motions; a motion its outcome and the votes
   * per party. An unknown or removed entity says so.
   */
  async getDocument(args: OriDocumentArgs): Promise<OriDocumentResult> {
    const entityId = args.entity_id.trim();
    if (!ORI_ENTITY_ID_RE.test(entityId)) {
      throw new InvalidInputError(`'${entityId}' is geen ORI-entity-id (bijv. 'document:notubiz:gemeente:delft:17299426').`, "Neem data.id over uit ori_search.");
    }
    const endpoint = `${ORI_ENTITY_ENDPOINT}/${encodeURIComponent(entityId)}`;
    const maxChars = Math.max(1, Math.min(ORI_TEXT_MAX_CHARS, args.max_chars ?? ORI_TEXT_DEFAULT_CHARS));
    const offset = Math.max(0, Math.floor(args.offset ?? 0));
    const zoekterm = args.zoekterm?.trim() || undefined;
    const params = stringParams({
      entity_id: entityId,
      max_chars: String(maxChars),
      offset: offset ? String(offset) : undefined,
      zoekterm,
      pagina: args.pagina !== undefined ? String(args.pagina) : undefined,
    });
    const notes: string[] = [];
    if (args.pagina !== undefined) {
      notes.push(`pagina '${args.pagina}' is niet toegepast: ORI geeft de tekst zonder paginagrenzen. Gebruik zoekterm voor de passages met een term, of offset (next_offset) om verder te lezen.`);
    }

    let entity: Entity;
    try {
      // Not in the shared HTTP cache: a text runs to megabytes and only part of it is returned.
      entity = (await getJson<Entity>(endpoint, { connector: CONNECTOR, timeoutMs: DOCUMENT_TIMEOUT_MS, retries: 1, disableCache: true })).data;
    } catch (error) {
      if (error instanceof SourceRequestError && (error.status === 404 || error.status === 410)) {
        const removed = error.status === 410;
        return {
          not_found: removed ? "removed" : "entity",
          endpoint,
          params,
          access_note: [
            ...notes,
            removed
              ? `ORI heeft '${entityId}' verwijderd (HTTP 410): de bron stelt het niet meer beschikbaar of het is op verzoek weggehaald. Vraag de griffie om de inhoud.`
              : `ORI kent geen '${entityId}' (HTTP 404). Gebruik data.id uit ori_search; ids van het oude ORI (een getal met een index als 'ori_delft') bestaan niet meer.`,
          ].join(" "),
        };
      }
      throw error;
    }

    const id = str(entity.entityId) || entityId;
    const parsed = parseEntityId(id);
    const type = str(entity.entityType);
    const pageUrl = oriPageUrl(id);
    const download = linkOf(entity.downloadUrl) || linkOf(entity.pdfUrl);
    const sourceUrl = linkOf(entity.sourceUrl);
    const sortDate = str(entity.sortDate);
    const item: OriItem = compact({
      id,
      title: str(entity.title),
      type,
      type_label: str(entity.entityTypeLabel),
      organization: str(entity.organization),
      organization_type: parsed?.layer,
      source_system: parsed ? SYSTEM_NAMES[parsed.supplier] ?? parsed.supplier : undefined,
      publishedAt: sortDate,
      date_label: str(entity.date),
      date_modified: str(entity.dateModifiedIso).slice(0, 10),
      url: type === "Meeting" ? sourceUrl || pageUrl : download || sourceUrl || pageUrl,
      page_url: pageUrl,
      download_url: download,
      source_url: sourceUrl,
      content_type: str(entity.contentType),
      meeting_id: str(entity.meetingId),
      api_url: endpoint,
    });

    if (type === "Meeting") {
      const agenda = flattenAgenda(entity.agenda);
      const motions = Array.isArray(entity.motions) ? entity.motions : [];
      const recordings = Array.isArray(entity.recordings) ? entity.recordings : [];
      item.agenda = agenda.slice(0, MAX_AGENDA_ITEMS).map((a) => {
        const documents = (Array.isArray(a.documents) ? a.documents : []).map((d) => compact({ id: str(d.id), name: str(d.name) }));
        return compact({ number: str(a.number), title: str(a.title), ...(documents.length ? { documents } : {}) });
      });
      if (motions.length) {
        item.motions = motions.slice(0, MAX_MOTIONS).map((m) => compact({ id: str(m.id), name: str(m.name), result: str(m.result), tally: m.tally ?? undefined, attachment_id: str(m.attachment_id) }));
      }
      if (recordings.length) {
        item.recordings = recordings.length;
        item.recordings_with_transcript = recordings.filter((r) => Array.isArray(r.segments) && r.segments.length > 0).length;
      }
      item.text_available = false;
      item.text_unavailable_reason = "not_a_document";
      const documentCount = agenda.reduce((n, a) => n + (Array.isArray(a.documents) ? a.documents.length : 0), 0);
      notes.push(
        `Dit is een vergadering, geen document, en heeft zelf geen tekst: ${agenda.length} agendapunten${agenda.length > MAX_AGENDA_ITEMS ? ` (de eerste ${MAX_AGENDA_ITEMS} getoond)` : ""} met ${documentCount} documenten (lees ze met ori_document_get, entity_id = agenda[].documents[].id)${motions.length ? `, ${motions.length} moties met uitslag in motions${motions.length > MAX_MOTIONS ? ` (de eerste ${MAX_MOTIONS})` : ""}` : ""}.${zoekterm ? " zoekterm is niet toegepast." : ""}`,
      );
      return { item, endpoint, params, access_note: notes.join(" ") };
    }

    if (type === "Motion" && entity.motion) {
      const m = entity.motion;
      const votes = Array.isArray(m.votes) ? m.votes : [];
      item.motion = compact({
        name: str(m.name),
        motion_type: str(m.motion_type),
        status: str(m.status),
        result: str(m.result),
        tally: m.tally ?? undefined,
        ...(votes.length ? { votes: votes.length, votes_by_party: votesByParty(votes) } : {}),
      });
      const textId = str(entity.pdfEntityId);
      if (textId) item.text_entity_id = textId;
    }

    const text = str(entity.markdownText);
    if (!text) {
      item.text_available = false;
      item.text_unavailable_reason = type === "Document" ? "no_extracted_text" : "not_a_document";
      if (type === "Document") {
        notes.push(`ORI heeft uit dit document geen tekst gehaald (bijvoorbeeld een scan zonder tekstlaag of een bestand dat niet gelezen kon worden); er is geen tekst, wel het bestand${download ? `: ${download}` : ""}.`);
      } else if (type === "Motion") {
        notes.push(`Een motie heeft zelf geen tekst; de uitslag en de stemmen per partij staan in motion.${item.text_entity_id ? ` De tekst staat in document '${String(item.text_entity_id)}': lees die met ori_document_get.` : " ORI heeft er geen document bij."}`);
      } else {
        notes.push(`Dit ORI-record (${type || "onbekend type"}) heeft geen tekst.`);
      }
      return { item, endpoint, params, access_note: notes.join(" ") };
    }

    // --- text ------------------------------------------------------
    let body = text;
    if (zoekterm) {
      const found = passagesWithTerm(text, zoekterm);
      item.zoekterm_hits = found.hits;
      item.zoekterm_passages = found.passages.length;
      item.zoekterm_match = found.allWords ? "alle_woorden" : "letterlijk";
      if (!found.passages.length) {
        notes.push(`'${zoekterm}' komt niet voor in de tekst (hoofdletters en accenten genegeerd).`);
      } else if (found.allWords) {
        notes.push(`'${zoekterm}' staat nergens letterlijk; dit ${found.passages.length === 1 ? "is de passage" : `zijn de ${found.passages.length} passages`} met alle woorden ervan.`);
      } else {
        notes.push(`'${zoekterm}' komt ${found.hits} keer voor; ${found.passages.length === 1 ? "de passage staat" : `de ${found.passages.length} passages staan`} hieronder, gescheiden door [...].`);
      }
      body = found.passages.join("\n\n[...]\n\n");
    }
    const part = body.slice(offset, offset + maxChars);
    item.text_available = true;
    item.text = part;
    item.text_format = "markdown";
    item.text_chars = part.length;
    item.text_total_chars = body.length;
    if (offset) item.offset = offset;
    item.text_truncated = offset + maxChars < body.length;
    if (item.text_truncated) {
      item.next_offset = offset + maxChars;
      notes.push(`Tekst afgekapt: tekens ${offset}-${offset + part.length} van ${body.length}. Lees verder met offset ${offset + maxChars}${zoekterm ? " en dezelfde zoekterm" : ""}, of verhoog max_chars (max ${ORI_TEXT_MAX_CHARS}).`);
    } else if (offset && offset >= body.length && body.length) {
      notes.push(`offset ${offset} ligt voorbij het einde van de tekst (${body.length} tekens).`);
    }
    notes.push(`De tekst is ORI's automatische extractie uit het bestand (Markdown); opmaak en tabellen kunnen afwijken${download ? `, het bestand is ${download}` : ""}.`);
    return { item, endpoint, params, access_note: notes.join(" ") };
  }

  /**
   * ORI's organisations (GET /api/sources, also those ORI no longer imports:
   * their documents still answer searches), cached for a day. When a reload
   * fails, the list loaded earlier serves for SOURCES_RETRY_MS more; without
   * one, the search that needed the list fails.
   */
  private async loadSources(): Promise<OriSourceEntry[]> {
    const now = Date.now();
    if (this.sources && (this.sources.expiresAt > now || now < this.sourcesRetryAt)) return this.sources.value;
    try {
      const { data } = await getJson<{ sources?: OriSourceEntry[] }>(ORI_SOURCES_ENDPOINT, {
        connector: CONNECTOR,
        timeoutMs: SOURCES_TIMEOUT_MS,
        retries: 1,
      });
      const list = (Array.isArray(data.sources) ? data.sources : []).filter((s) => typeof s?.key === "string" && typeof s?.label === "string");
      if (!list.length) {
        throw new SourceRequestError({ message: "ORI's organisation list was empty", endpoint: ORI_SOURCES_ENDPOINT, code: "malformed_response" });
      }
      this.sources = { value: list, expiresAt: now + SOURCES_TTL_MS };
      return list;
    } catch (error) {
      this.sourcesRetryAt = now + SOURCES_RETRY_MS;
      if (this.sources) return this.sources.value;
      throw error;
    }
  }
}
