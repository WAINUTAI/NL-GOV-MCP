import type { AppConfig } from "../types.js";
import { getJson } from "../utils/http.js";
import { InvalidInputError } from "../utils/response.js";
import { DNB_CATALOG, DNB_CATALOG_VERSION, type DnbCatalogEntry } from "./dnb-catalog.js";

/**
 * DNB Statistics API (De Nederlandsche Bank) — key-vereist REST.
 *
 * Gateway: https://api.dnb.nl/statisticsdata/<versie>/<dataset-slug>, met de
 * subscription key in de header `Ocp-Apim-Subscription-Key` (gratis product
 * 'Public' op api.portal.dnb.nl). De lijst met datasets staat achter een
 * My DNB-login; src/sources/dnb-catalog.ts is daarom uit de officiële
 * OpenAPI-definitie gegenereerd (zie scripts/generate-dnb-catalog.mjs).
 *
 * `dataset` mag zijn:
 *  - een kale slug uit de catalogus ("exchange-rates-of-the-euro-and-gold-price-day"),
 *    die onder statisticsdata/<catalogusversie>/ wordt gehangen;
 *  - een pad "statisticsdata/<versie>/<slug>" of een volledige URL op https://api.dnb.nl.
 * Een onbekende slug (kaal, of onder de catalogusversie) wordt vóór elk verzoek
 * geweigerd met de dichtstbijzijnde catalogusnamen. Een pad onder een andere
 * versie gaat ongewijzigd door: DNB kan nieuwere versies uitrollen.
 *
 * Respons (statisticsdata): { records: [...], _metadata: { page, pageSize,
 * hasMorePages, totalCount, lastReleaseDate, isDeprecated, expectedRemovalDate } }.
 * De API kent alleen page/pageSize/sort/sortDirection; een periodefilter
 * gebeurt hier, client-side, op de nieuwste pagina's (sort=period desc).
 */
const DNB_STATISTICS_BASE = "https://api.dnb.nl";

/** DNB-datazoekpagina — canonieke landingsplek voor een menselijke lezer. */
export const DNB_DATA_SEARCH = "https://www.dnb.nl/en/statistics/data-search/";

/** HTTP-header waarmee DNB (Azure APIM) de subscription key verwacht. */
export const DNB_SUBSCRIPTION_HEADER = "Ocp-Apim-Subscription-Key";

/** Records per page; the API's default (minimum 500, 0 = everything at once). */
const DNB_PAGE_SIZE = 2000;
/** Pages read per call at most (newest first) when a period or text filter needs more than the first. */
const DNB_MAX_PAGES = 5;

export interface DnbSearchArgs {
  /** Kale slug, pad 'statisticsdata/<versie>/<slug>' of volledige URL op api.dnb.nl. */
  dataset: string;
  /** Optionele vrije tekst; client-side filter op periode/dimensies/eenheid/waarde. */
  query?: string;
  /** Optionele startperiode, bijv. "2020", "2020-01", "2020Q2" of "2020-01-31". */
  startPeriod?: string;
  /** Optionele eindperiode, inclusief. */
  endPeriod?: string;
  rows: number;
}

export interface DnbDataPoint {
  id: string;
  title: string;
  dataset: string;
  period: string;
  value: number | string | null;
  unit?: string;
  label?: string;
  frequency?: string;
  /** Record fields besides period and value (DNB's breakdown, e.g. currency, sector). */
  dimensions?: Record<string, string>;
  url: string;
}

export interface DnbSearchResult {
  items: DnbDataPoint[];
  total: number;
  endpoint: string;
  params: Record<string, string>;
  access_note?: string;
  /** Catalogue entry of the dataset, when known. */
  catalog?: DnbCatalogEntry;
  /** _metadata.lastReleaseDate (or the top-level lastReleaseDate): when DNB released this data. */
  lastReleaseDate?: string;
  isDeprecated?: boolean;
  expectedRemovalDate?: string;
}

function str(x: unknown): string {
  return x === undefined || x === null ? "" : String(x);
}

/** Externe waarde → number wanneer numeriek, anders trimmed string, anders null. */
function coerceValue(x: unknown): number | string | null {
  if (x === undefined || x === null) return null;
  if (typeof x === "number") return Number.isFinite(x) ? x : null;
  const s = String(x).trim();
  if (s === "") return null;
  const n = Number(s.replace(",", "."));
  return Number.isFinite(n) && /^[-+]?[0-9.,]+$/.test(s) ? n : s;
}

/**
 * Haal de datapunt-array uit een DNB-respons. Accepteert een top-level array
 * of een object met een van de gangbare container-keys, eventueel genest.
 */
function asObservations(data: unknown, depth = 0): Array<Record<string, unknown>> {
  if (Array.isArray(data)) return data as Array<Record<string, unknown>>;
  if (!data || typeof data !== "object" || depth > 3) return [];
  const obj = data as Record<string, unknown>;
  const keys = [
    "records",
    "observations",
    "dataPoints",
    "datapoints",
    "data",
    "value",
    "values",
    "results",
    "items",
    "series",
  ];
  for (const key of keys) {
    const v = obj[key];
    if (Array.isArray(v)) return v as Array<Record<string, unknown>>;
  }
  // Één niveau dieper proberen (bijv. { result: { data: [...] } }).
  for (const key of ["result", "data", "payload", "response"]) {
    const v = obj[key];
    if (v && typeof v === "object" && !Array.isArray(v)) {
      const nested = asObservations(v, depth + 1);
      if (nested.length) return nested;
    }
  }
  return [];
}

function pick(row: Record<string, unknown>, keys: string[]): unknown {
  for (const k of keys) {
    if (row[k] !== undefined && row[k] !== null) return row[k];
  }
  return undefined;
}

const PERIOD_KEYS = ["period", "Period", "PERIOD", "periode", "date", "Date", "time", "TIME_PERIOD", "timePeriod"];
const VALUE_KEYS = ["value", "Value", "VALUE", "marketValue", "waarde", "observation", "OBS_VALUE", "obsValue", "amount"];
const UNIT_KEYS = ["unit", "Unit", "UNIT", "unitOfMeasure", "eenheid", "measure"];
const LABEL_KEYS = ["label", "Label", "name", "Name", "title", "description", "omschrijving", "series"];
const FREQUENCY_KEYS = ["frequency", "Frequency", "FREQ", "freq"];
const ID_KEYS = ["id", "Id", "key", "seriesKey"];

/** "2025-01-01T00:00:00+00:00" → "2025-01-01": DNB stamps every period at midnight. */
function cleanPeriod(raw: string): string {
  const m = /^(\d{4}-\d{2}-\d{2})T00:00:00(?:\.0+)?(?:Z|[+-]00:?00)?$/.exec(raw);
  return m ? m[1] : raw;
}

function normalize(
  row: Record<string, unknown>,
  dataset: string,
  datasetUrl: string,
  index: number,
  entry?: DnbCatalogEntry,
): DnbDataPoint {
  const period = cleanPeriod(str(pick(row, PERIOD_KEYS)));
  const valueKeys = entry?.valueField ? [entry.valueField, ...VALUE_KEYS] : VALUE_KEYS;
  const value = coerceValue(pick(row, valueKeys));
  const unit = str(pick(row, UNIT_KEYS)) || entry?.unit || undefined;
  const frequency = str(pick(row, FREQUENCY_KEYS)) || undefined;

  // Every other scalar field is a breakdown (currency, sector, instrument, ...).
  const skip = new Set([...PERIOD_KEYS, ...valueKeys, ...UNIT_KEYS, ...FREQUENCY_KEYS, ...ID_KEYS]);
  const dimensions: Record<string, string> = {};
  for (const [k, v] of Object.entries(row)) {
    if (skip.has(k) || v === null || v === undefined || typeof v === "object") continue;
    const s = String(v).trim();
    if (s) dimensions[k] = s.length > 300 ? `${s.slice(0, 299)}…` : s;
  }
  const explicitLabel = str(pick(row, LABEL_KEYS));
  const label = explicitLabel || Object.values(dimensions).join(" | ") || undefined;
  const id = str(pick(row, ID_KEYS)) || `${dataset}#${period || index}${label ? `#${label}` : ""}`;

  return {
    id,
    title: label ? `${label}${period ? ` (${period})` : ""}` : `${dataset}${period ? ` — ${period}` : ""}`,
    dataset,
    period,
    value,
    unit,
    label,
    frequency,
    ...(Object.keys(dimensions).length ? { dimensions } : {}),
    url: datasetUrl,
  };
}

function matchesQuery(dp: DnbDataPoint, query?: string): boolean {
  if (!query) return true;
  const needle = query.toLowerCase();
  const hay = [dp.period, dp.label, dp.unit, dp.frequency, String(dp.value ?? ""), ...Object.values(dp.dimensions ?? {})]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  return hay.includes(needle);
}

/**
 * A period bound as a comparable prefix: "2024", "2024-03", "2024-03-31";
 * "2024Q2" / "2024-Q2" becomes the quarter's first month (start) or last month
 * (end). Anything else is refused.
 */
function periodBound(raw: string | undefined, side: "start" | "end"): string | undefined {
  if (raw === undefined) return undefined;
  const s = raw.trim();
  if (!s) return undefined;
  const q = /^(\d{4})-?Q([1-4])$/i.exec(s);
  if (q) {
    const month = (Number(q[2]) - 1) * 3 + (side === "start" ? 1 : 3);
    return `${q[1]}-${String(month).padStart(2, "0")}`;
  }
  if (/^\d{4}(-\d{2}(-\d{2})?)?$/.test(s)) return s;
  throw new InvalidInputError(
    `Ongeldige ${side === "start" ? "startPeriod" : "endPeriod"} '${s.slice(0, 40)}'.`,
    "Geef een periode als '2024', '2024-03', '2024-03-31' of '2024Q2'.",
  );
}

/** Whether a period ("2024-03-31") lies within [start, end], both as prefixes and inclusive. */
function inPeriod(period: string, start?: string, end?: string): boolean {
  if (!start && !end) return true;
  if (!period) return false;
  if (start && period.slice(0, start.length) < start) return false;
  if (end && period.slice(0, end.length) > end) return false;
  return true;
}

// ---------------------------------------------------------------------------
// Catalogue
// ---------------------------------------------------------------------------

const BY_SLUG = new Map(DNB_CATALOG.map((e) => [e.slug, e]));

/** The API path of a catalogue dataset: 'statisticsdata/<version>/<slug>'. */
export function dnbDatasetPath(slug: string): string {
  return `statisticsdata/${DNB_CATALOG_VERSION}/${slug}`;
}

export function dnbCatalogEntry(slug: string): DnbCatalogEntry | undefined {
  return BY_SLUG.get(slug.toLowerCase());
}

const STOPWORDS = new Set([
  "de", "het", "een", "van", "voor", "in", "op", "en", "met", "naar", "per", "over", "bij", "uit", "door",
  "the", "of", "and", "by", "for", "to", "on", "with", "dnb", "data", "dataset", "datasets", "statistiek",
  "statistieken", "statistics", "cijfers", "tabel", "nederland", "nederlandse", "dutch",
]);

/**
 * Dutch words → English catalogue terms. A key of 5+ letters also matches
 * inside a compound ('hypotheekrente', 'pensioenfondsen'); shorter keys only
 * at the start of a word.
 */
const NL_EN: Array<[string, string[]]> = [
  ["hypothe", ["mortgage"]],
  ["woning", ["mortgage", "residential"]],
  ["pensioen", ["pension"]],
  ["dekkingsgraad", ["pension fund", "ftk"]],
  ["rente", ["interest", "irts"]],
  ["wisselkoers", ["exchange rate"]],
  ["valuta", ["exchange rate", "currency"]],
  ["koers", ["exchange rate"]],
  ["goud", ["gold"]],
  ["verzeker", ["insur"]],
  ["spaar", ["saving", "deposit"]],
  ["sparen", ["saving", "deposit"]],
  ["deposito", ["deposit"]],
  ["lening", ["loan"]],
  ["krediet", ["credit", "loan"]],
  ["kredietverlening", ["lending", "loan"]],
  ["betalingsbalans", ["balance of payments"]],
  ["betaling", ["payment"]],
  ["betaal", ["payment"]],
  ["pinbetaling", ["card payment"]],
  ["kaart", ["card"]],
  ["fraude", ["fraud"]],
  ["effect", ["securities"]],
  ["aandel", ["share"]],
  ["obligatie", ["bond"]],
  ["beleg", ["investment"]],
  ["investering", ["investment"]],
  ["fonds", ["fund"]],
  ["huishoud", ["household"]],
  ["bedrijf", ["corporation", "compan"]],
  ["bedrijven", ["corporation", "compan"]],
  ["onderneming", ["corporation", "compan"]],
  ["bank", ["bank", "mfi"]],
  ["balans", ["balance sheet"]],
  ["uitgave", ["spending"]],
  ["besteding", ["spending"]],
  ["buitenland", ["abroad", "external", "geograph"]],
  ["binnenland", ["domestic"]],
  ["duurza", ["sustainab", "esg"]],
  ["monetair", ["monetary"]],
  ["geldhoeveelheid", ["monetary aggregate"]],
  ["contant", ["cash"]],
  ["macro", ["macroeconomic"]],
  ["premie", ["premium"]],
  ["schade", ["claim", "non-life"]],
  ["levensverzeker", ["life insur"]],
  ["kwartaal", ["quarter"]],
  ["maand", ["month"]],
  ["jaar", ["year"]],
  ["dagelijks", ["day"]],
  ["securitisatie", ["securitis"]],
];

function fold(s: string): string {
  return s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
}

/** The query's terms, each with its alternatives (the word itself, a singular, English for Dutch). */
function queryTerms(query: string): string[][] {
  const tokens = fold(query)
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 2 && !STOPWORDS.has(t))
    .slice(0, 20);
  return tokens.map((t) => {
    const alts = new Set([t]);
    if (t.length > 4 && t.endsWith("s")) alts.add(t.slice(0, -1));
    for (const [nl, en] of NL_EN) {
      if (nl.length >= 5 ? t.includes(nl) : t.startsWith(nl)) en.forEach((x) => alts.add(x));
    }
    return [...alts];
  });
}

interface IndexedEntry {
  entry: DnbCatalogEntry;
  /** Text fields with their weight: title and slug count most. */
  fields: Array<[string, number]>;
}

const INDEX: IndexedEntry[] = DNB_CATALOG.map((entry) => ({
  entry,
  fields: [
    [fold(`${entry.title} ${entry.slug.replace(/-/g, " ")}`), 3],
    [fold(entry.category), 2],
    [fold(`${entry.description} ${entry.unit ?? ""} ${entry.dimensions.join(" ")}`), 1],
  ],
}));

function scoreEntry(ix: IndexedEntry, terms: string[][]): { matched: number; score: number } {
  let matched = 0;
  let score = 0;
  for (const alts of terms) {
    let best = 0;
    for (const [text, weight] of ix.fields) {
      if (weight > best && alts.some((a) => text.includes(a))) best = weight;
    }
    if (best > 0) {
      matched += 1;
      // More of a word's alternatives in the title ('dekkingsgraad': 'pension fund' and 'ftk') ranks higher.
      score += best + 0.25 * Math.max(0, alts.filter((a) => ix.fields[0][0].includes(a)).length - 1);
    }
  }
  return { matched, score };
}

/**
 * Search the catalogue on title, slug, DNB topic, description, unit and
 * dimensions; Dutch words are mapped to the English catalogue terms. Best
 * matches first (most query words matched, then weight); deprecated datasets
 * after current ones. An empty query lists the whole catalogue.
 */
export function searchDnbCatalog(query: string | undefined): DnbCatalogEntry[] {
  const terms = queryTerms(query ?? "");
  if (!terms.length) return [...DNB_CATALOG].sort((a, b) => Number(!!a.deprecated) - Number(!!b.deprecated));
  return INDEX.map((ix, order) => ({ ix, order, ...scoreEntry(ix, terms) }))
    .filter((x) => x.matched > 0)
    .sort(
      (a, b) =>
        b.matched - a.matched ||
        b.score - a.score ||
        Number(!!a.ix.entry.deprecated) - Number(!!b.ix.entry.deprecated) ||
        a.order - b.order,
    )
    .map((x) => x.ix.entry);
}

/** Dice coefficient over character bigrams. */
function dice(a: string, b: string): number {
  const grams = (s: string) => {
    const m = new Map<string, number>();
    for (let i = 0; i < s.length - 1; i += 1) {
      const g = s.slice(i, i + 2);
      m.set(g, (m.get(g) ?? 0) + 1);
    }
    return m;
  };
  const ga = grams(a);
  const gb = grams(b);
  let shared = 0;
  for (const [g, n] of ga) shared += Math.min(n, gb.get(g) ?? 0);
  const total = Math.max(a.length - 1, 0) + Math.max(b.length - 1, 0);
  return total ? (2 * shared) / total : 0;
}

/** The catalogue slugs closest to an unknown one: shared words plus spelling likeness. */
export function suggestDnbSlugs(input: string, n = 5): string[] {
  const needle = fold(input).slice(0, 200);
  const terms = queryTerms(needle.replace(/[-_/]+/g, " "));
  return INDEX.map((ix) => {
    const { matched } = terms.length ? scoreEntry(ix, terms) : { matched: 0 };
    return { slug: ix.entry.slug, score: (terms.length ? matched / terms.length : 0) + dice(needle, ix.entry.slug) };
  })
    .sort((a, b) => b.score - a.score)
    .slice(0, n)
    .map((x) => x.slug);
}

// ---------------------------------------------------------------------------
// Endpoint resolution
// ---------------------------------------------------------------------------

const DNB_HOST = new URL(DNB_STATISTICS_BASE).hostname;
const SLUG_RE = /^[a-z0-9][a-z0-9-]*$/i;

interface ResolvedDataset {
  /** URL to fetch (without the paging/sort parameters). */
  url: string;
  /** Short name for records and summaries: the slug when known, else the input. */
  name: string;
  /** Whether the URL is a statisticsdata endpoint (paging, sort and _metadata apply). */
  statisticsdata: boolean;
  entry?: DnbCatalogEntry;
}

function unknownDataset(input: string, slug: string): InvalidInputError {
  const suggestions = suggestDnbSlugs(slug);
  return new InvalidInputError(
    `Onbekende DNB-dataset '${input.slice(0, 200)}': geen dataset in de DNB-catalogus (${DNB_CATALOG_VERSION}, ${DNB_CATALOG.length} datasets).`,
    `Bedoelde je: ${suggestions.join(", ")}? Zoek in de catalogus met dnb_statistics_search zonder 'dataset' en met een 'query' (bijv. 'hypotheek', 'pension', 'exchange rate').`,
    { suggestions },
  );
}

function fromSlug(input: string, slug: string): ResolvedDataset {
  const entry = dnbCatalogEntry(slug);
  if (!entry) throw unknownDataset(input, slug);
  return {
    url: `${DNB_STATISTICS_BASE}/${dnbDatasetPath(entry.slug)}`,
    name: entry.slug,
    statisticsdata: true,
    entry,
  };
}

/**
 * Bouw de dataset-endpoint-URL uit een slug, pad of volledige URL. The request
 * carries the operator's subscription key, so it goes to the DNB gateway only:
 * a full URL must be https on exactly api.dnb.nl, without user info or port.
 * Anything else is refused before any request.
 */
function resolveDataset(dataset: string): ResolvedDataset {
  const trimmed = dataset.trim();
  let path: string;
  let passthrough: string;
  // Anything with a scheme ("https:", "http:", "file:", ...) is read as a URL, not as a path.
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
    let url: URL | undefined;
    try {
      url = new URL(trimmed);
    } catch {
      url = undefined;
    }
    if (!url || url.protocol !== "https:" || url.hostname !== DNB_HOST || url.port || url.username || url.password) {
      throw new InvalidInputError(
        `Ongeldige dataset '${trimmed.slice(0, 200)}': geef een dataset-slug, een pad als 'statisticsdata/<versie>/<dataset-slug>' of een volledige URL op ${DNB_STATISTICS_BASE}/ (https, zonder poort of gebruikersnaam).`,
        `Geef 'dataset' als slug, bijv. 'exchange-rates-of-the-euro-and-gold-price-day', als pad 'statisticsdata/${DNB_CATALOG_VERSION}/<slug>', of als URL die begint met ${DNB_STATISTICS_BASE}/. Een andere host, http, een poort of een gebruikersnaam wordt geweigerd: de subscription key gaat alleen naar de DNB-gateway.`,
      );
    }
    path = url.search || url.hash ? "" : url.pathname;
    passthrough = url.toString();
  } else {
    const rel = trimmed.replace(/^\/+/, "");
    path = /[?#]/.test(rel) ? "" : rel;
    passthrough = `${DNB_STATISTICS_BASE}/${rel}`;
  }

  const segments = path.split("/").filter(Boolean);
  if (segments.length === 1 && SLUG_RE.test(segments[0])) return fromSlug(trimmed, segments[0]);
  if (segments[0]?.toLowerCase() === "statisticsdata") {
    if (segments.length === 2 && SLUG_RE.test(segments[1])) return fromSlug(trimmed, segments[1]);
    if (segments.length === 3) {
      const [, version, slug] = segments;
      if (version.toLowerCase() === DNB_CATALOG_VERSION.toLowerCase()) return fromSlug(trimmed, slug);
      // Another version: DNB may have rolled out a newer one; pass it on.
      const entry = dnbCatalogEntry(slug);
      return { url: passthrough, name: entry?.slug ?? slug, statisticsdata: true, entry };
    }
  }
  return { url: passthrough, name: trimmed.slice(0, 200), statisticsdata: false };
}

interface DnbMetadata {
  page?: number;
  pageSize?: number;
  hasMorePages?: boolean;
  totalCount?: number;
  lastReleaseDate?: string;
  isDeprecated?: boolean;
  expectedRemovalDate?: string | null;
}

function metadataOf(data: unknown): DnbMetadata & { topRelease?: string } {
  if (!data || typeof data !== "object" || Array.isArray(data)) return {};
  const obj = data as Record<string, unknown>;
  const meta = obj._metadata && typeof obj._metadata === "object" ? (obj._metadata as DnbMetadata) : {};
  return { ...meta, topRelease: typeof obj.lastReleaseDate === "string" ? obj.lastReleaseDate : undefined };
}

function dateOnly(s: string | undefined | null): string | undefined {
  if (!s) return undefined;
  const m = /^\d{4}-\d{2}-\d{2}/.exec(s);
  return m ? m[0] : s;
}

export class DnbStatisticsSource {
  constructor(
    private readonly config: AppConfig,
    private readonly apiKey: string,
  ) {}

  async search(args: DnbSearchArgs): Promise<DnbSearchResult> {
    const rows = Math.min(Math.max(args.rows, 1), this.config.limits.maxRows);
    const resolved = resolveDataset(args.dataset);
    const start = periodBound(args.startPeriod, "start");
    const end = periodBound(args.endPeriod, "end");
    const headers = { [DNB_SUBSCRIPTION_HEADER]: this.apiKey, Accept: "application/json" };

    // statisticsdata: newest first, one page of DNB_PAGE_SIZE at a time. Other paths: one plain request.
    const baseQuery: Record<string, string> = resolved.statisticsdata
      ? { pageSize: String(DNB_PAGE_SIZE), sort: "period", sortDirection: "desc" }
      : { ...(args.startPeriod ? { startPeriod: args.startPeriod } : {}), ...(args.endPeriod ? { endPeriod: args.endPeriod } : {}) };

    const filtered: DnbDataPoint[] = [];
    let endpoint = "";
    let firstMeta: ReturnType<typeof metadataOf> = {};
    let scanned = 0;
    let pagesRead = 0;
    let stoppedEarly = false;
    const maxPages = resolved.statisticsdata ? DNB_MAX_PAGES : 1;

    for (let page = 1; page <= maxPages; page += 1) {
      const query = resolved.statisticsdata ? { ...baseQuery, page: String(page) } : baseQuery;
      const { data, meta } = await getJson<unknown>(resolved.url, { query, headers, connector: "dnb" });
      pagesRead += 1;
      const md = metadataOf(data);
      if (page === 1) {
        endpoint = meta.url;
        firstMeta = md;
      }
      const observations = asObservations(data);
      scanned += observations.length;
      let oldest: string | undefined;
      observations.forEach((row, i) => {
        const dp = normalize(row, resolved.name, resolved.url, scanned - observations.length + i, resolved.entry);
        if (dp.period && (!oldest || dp.period < oldest)) oldest = dp.period;
        if (inPeriod(dp.period, start, end) && matchesQuery(dp, args.query)) filtered.push(dp);
      });

      if (!resolved.statisticsdata || !md.hasMorePages || !observations.length) break;
      // Newest first: past the start of the period nothing older can match.
      if (start && oldest && oldest.slice(0, start.length) < start) break;
      if (filtered.length >= rows) break;
      if (page === maxPages) stoppedEarly = true;
    }

    const filteredClientSide = Boolean(args.query || start || end);
    const totalCount = typeof firstMeta.totalCount === "number" ? firstMeta.totalCount : undefined;
    const total = !filteredClientSide && resolved.statisticsdata && totalCount !== undefined ? totalCount : filtered.length;
    const lastReleaseDate = firstMeta.lastReleaseDate ?? firstMeta.topRelease;
    const removal = dateOnly(firstMeta.expectedRemovalDate);
    const deprecated = firstMeta.isDeprecated === true || (firstMeta.isDeprecated === undefined && resolved.entry?.deprecated === true);

    const notes: string[] = [];
    if (deprecated) {
      notes.push(
        `LET OP: DNB markeert deze dataset als deprecated${removal ? `; de data verdwijnt op ${removal}` : " (verdwijnt binnenkort)"}. Zoek een opvolger met dnb_statistics_search zonder 'dataset'.`,
      );
    }
    if (resolved.entry) {
      notes.push(`Dataset: ${resolved.entry.title}${resolved.entry.unit ? ` (eenheid: ${resolved.entry.unit})` : ""}.`);
    }
    if (lastReleaseDate) notes.push(`Laatste publicatie door DNB: ${dateOnly(lastReleaseDate)}.`);
    if (resolved.statisticsdata) {
      notes.push(
        filteredClientSide
          ? `Nieuwste records eerst; periode-/tekstfilter client-side over ${scanned}${totalCount !== undefined ? ` van ${totalCount}` : ""} records (${pagesRead} pagina${pagesRead === 1 ? "" : "'s"}).`
          : "Nieuwste records eerst (sort=period desc).",
      );
      if (stoppedEarly) {
        notes.push(`Gestopt na ${DNB_MAX_PAGES} pagina's van ${DNB_PAGE_SIZE}: oudere records niet doorzocht; vernauw met startPeriod/endPeriod.`);
      }
    }
    notes.push(
      "Bron: DNB Statistics API (api.dnb.nl), licentie CC-BY 4.0. 'dataset' is een slug uit de catalogus (zoek met dnb_statistics_search zonder 'dataset'), een pad 'statisticsdata/<versie>/<slug>' of een URL op https://api.dnb.nl.",
    );

    return {
      items: filtered.slice(0, rows),
      total,
      endpoint,
      params: {
        dataset: args.dataset.trim().slice(0, 200),
        rows: String(rows),
        ...(args.startPeriod ? { startPeriod: args.startPeriod } : {}),
        ...(args.endPeriod ? { endPeriod: args.endPeriod } : {}),
        ...(args.query ? { q: args.query } : {}),
      },
      access_note: notes.join(" "),
      catalog: resolved.entry,
      lastReleaseDate: dateOnly(lastReleaseDate),
      ...(deprecated ? { isDeprecated: true } : {}),
      ...(removal ? { expectedRemovalDate: removal } : {}),
    };
  }
}
