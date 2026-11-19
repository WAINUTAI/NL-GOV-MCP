import type { AppConfig } from "../types.js";
import { getJson, getText, SourceRequestError } from "../utils/http.js";
import { placeVariants } from "../utils/place-aliases.js";

function uniqBy<T>(items: T[], keyFn: (item: T) => string): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const item of items) {
    const key = keyFn(item);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

/**
 * DUO onderwijsdata.
 *
 * `duo_schools` and `duo_exam_results` used to search the CKAN *dataset
 * catalogue*, so "welke basisschool in Tilburg" returned national dataset
 * descriptions instead of schools. Every CKAN resource here is datastore-backed
 * (`datastore_active: true`), which means the rows themselves are queryable with
 * server-side filters — so both tools now return real per-school records.
 */

export type OnderwijsSector = "po" | "vo" | "mbo" | "ho";

interface SectorResource {
  /** CKAN package the resource lives in. */
  packageId: string;
  /** Matched against the resource name to survive resource re-uploads. */
  resourceNamePattern: RegExp;
  /** Known resource id, used directly and as the fallback if lookup fails. */
  resourceId: string;
  label: string;
  /** Field holding the school/institution name for this sector. */
  nameField: string;
  /** Sector-specific extra field worth surfacing (school type / structure). */
  typeField?: string;
}

const SECTOR_RESOURCES: Record<OnderwijsSector, SectorResource> = {
  po: {
    packageId: "adressen_bo",
    resourceNamePattern: /alle vestigingen/i,
    resourceId: "dcc9c9a5-6d01-410b-967f-810557588ba4",
    label: "Vestigingen basisonderwijs",
    nameField: "VESTIGINGSNAAM",
  },
  vo: {
    packageId: "adressen_vo",
    resourceNamePattern: /vestigingen/i,
    resourceId: "5187f8d5-ff9c-4284-8e06-4311f0354956",
    label: "Vestigingen voortgezet onderwijs",
    nameField: "VESTIGINGSNAAM",
    typeField: "ONDERWIJSSTRUCTUUR",
  },
  mbo: {
    packageId: "adressen_mbo",
    resourceNamePattern: /instellingen/i,
    resourceId: "1a946297-a7ca-48d5-9ae8-19ad73bf8176",
    label: "Instellingen mbo",
    nameField: "INSTELLINGSNAAM",
    typeField: "MBO INSTELLINGSSOORT - NAAM",
  },
  ho: {
    packageId: "adressen_ho",
    resourceNamePattern: /instellingen/i,
    resourceId: "bf1da9c6-c688-4873-91b1-b12c9ac2c132",
    label: "Instellingen hoger onderwijs",
    nameField: "INSTELLINGSNAAM",
    typeField: "SOORT HO",
  },
};

/**
 * School years covered by the per-location exam dataset. DUO publishes newer
 * exam figures only as loose CSV downloads without a stable, discoverable URL,
 * so a request for 2024 is answered with an explanation rather than a schema
 * rejection — an assistant asking for "last year" should get a usable reply.
 */
const EXAM_YEAR_RANGE = { from: 2013, to: 2017 } as const;

/** Slagingspercentages en gemiddelde examencijfers per vestiging (VO). */
const EXAM_RESOURCE: SectorResource = {
  packageId: "03_voex-v1",
  resourceNamePattern: /slagingspercentage/i,
  resourceId: "0423457d-c69e-4950-a12c-51912fc48faf",
  label: "Slagingspercentages en gemiddelde examencijfers per vestiging",
  nameField: "INSTELLINGSNAAM VESTIGING",
};

export interface DuoSchoolItem {
  naam: string;
  instellingscode: string;
  vestigingscode: string;
  bevoegdGezag: string;
  onderwijstype: string;
  straat: string;
  postcode: string;
  plaats: string;
  gemeente: string;
  gemeentecode: string;
  provincie: string;
  denominatie: string;
  telefoon: string;
  website: string;
  url: string;
}

export interface DuoExamResultItem {
  school: string;
  brin: string;
  brinVestiging: string;
  gemeente: string;
  provincie: string;
  onderwijstype: string;
  schooljaar: number | null;
  examenkandidaten: number | null;
  geslaagden: number | null;
  gezakten: number | null;
  slagingspercentage: number | null;
  gemiddeldSchoolexamen: number | null;
  gemiddeldCentraalExamen: number | null;
  gemiddeldCijferlijst: number | null;
  url: string;
}

interface CkanResource {
  id?: unknown;
  name?: unknown;
  datastore_active?: unknown;
}

interface CkanPackageShow {
  result?: { resources?: CkanResource[] };
}

interface DatastoreSearchResponse {
  success?: boolean;
  result?: {
    total?: unknown;
    records?: Array<Record<string, unknown>>;
    fields?: Array<{ id?: unknown; type?: unknown }>;
  };
}

function str(value: unknown): string {
  if (value === null || value === undefined) return "";
  return String(value).trim();
}

function num(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  const raw = str(value).replace(",", ".");
  if (!raw) return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

/** DUO stores place/municipality names uppercase; filters are exact matches. */
function upper(value: string | undefined): string | undefined {
  const trimmed = (value ?? "").trim();
  return trimmed ? trimmed.toUpperCase() : undefined;
}

function normalizePostcode(value: string | undefined): string | undefined {
  const trimmed = (value ?? "").replace(/\s+/g, "").toUpperCase();
  return trimmed || undefined;
}

function schoolUrl(website: string, naam: string): string {
  const site = website.trim();
  if (site) return /^https?:\/\//i.test(site) ? site : `https://${site}`;
  return `https://onderwijsdata.duo.nl/dataset?q=${encodeURIComponent(naam)}`;
}

/* ------------------------------------------------------------------ */
/*  Local catalogue search (fallback when package_search is down)      */
/* ------------------------------------------------------------------ */

/** A complete catalogue is kept this long; it changes a few times a month. */
const CATALOG_TTL_MS = 60 * 60 * 1000;
/** A catalogue with gaps is kept briefly, so the next call tries the gaps again soon. */
const CATALOG_PARTIAL_TTL_MS = 5 * 60 * 1000;
/** Time budget for loading the whole catalogue (package_list + every package_show). */
const CATALOG_BUDGET_MS = 25_000;
const CATALOG_CONCURRENCY = 6;
/** Guard against a package_list that suddenly lists thousands of datasets. */
const CATALOG_MAX_PACKAGES = 500;

interface DuoCatalog {
  packages: Array<Record<string, unknown>>;
  /** package_show calls that failed or did not fit in the time budget. */
  failed: number;
  endpoint: string;
  loadedAt: number;
}

const catalogCache = new Map<string, DuoCatalog>();
const catalogInFlight = new Map<string, Promise<DuoCatalog>>();

/** Test hook: forget the cached catalogue. */
export function clearDuoCatalogCache(): void {
  catalogCache.clear();
  catalogInFlight.clear();
}

/**
 * Whether a package_search failure means "search is down" rather than "bad request":
 * a CKAN Search Error (HTTP 409, also what a broken Solr core gives), a 5xx or a time-out.
 */
function isSearchOutage(error: unknown): error is SourceRequestError {
  if (!(error instanceof SourceRequestError)) return false;
  if (error.code === "timeout") return true;
  const status = error.status ?? 0;
  return status === 409 || status >= 500;
}

async function loadCatalog(ckanBase: string): Promise<DuoCatalog> {
  const cached = catalogCache.get(ckanBase);
  if (cached) {
    const ttl = cached.failed > 0 ? CATALOG_PARTIAL_TTL_MS : CATALOG_TTL_MS;
    if (Date.now() - cached.loadedAt < ttl) return cached;
  }
  const running = catalogInFlight.get(ckanBase);
  if (running) return running;

  const load = fetchCatalog(ckanBase)
    .then((catalog) => {
      catalogCache.set(ckanBase, catalog);
      return catalog;
    })
    .finally(() => catalogInFlight.delete(ckanBase));
  catalogInFlight.set(ckanBase, load);
  return load;
}

async function fetchCatalog(ckanBase: string): Promise<DuoCatalog> {
  const deadline = Date.now() + CATALOG_BUDGET_MS;
  const { data, meta } = await getJson<{ result?: unknown }>(`${ckanBase}/package_list`, {
    connector: "duo",
    retries: 1,
  });
  if (!Array.isArray(data.result)) {
    throw new SourceRequestError({
      message: "DUO package_list gaf geen lijst met datasets",
      endpoint: meta.url,
      code: "malformed_response",
      status: meta.status,
    });
  }
  const names = data.result.map((n) => str(n)).filter(Boolean).slice(0, CATALOG_MAX_PACKAGES);

  const packages: Array<Record<string, unknown> | undefined> = new Array(names.length);
  let next = 0;
  let lastError: unknown;
  let stop = false;
  const worker = async () => {
    while (!stop && next < names.length) {
      const index = next++;
      const remaining = deadline - Date.now();
      if (remaining <= 0) return;
      try {
        const { data: pkg } = await getJson<{ result?: unknown }>(`${ckanBase}/package_show`, {
          query: { id: names[index] },
          connector: "duo",
          retries: 1,
          timeoutMs: Math.min(10_000, remaining),
          callerBudget: remaining < 10_000,
        });
        if (pkg.result && typeof pkg.result === "object" && !Array.isArray(pkg.result)) {
          packages[index] = pkg.result as Record<string, unknown>;
        }
      } catch (error) {
        lastError = error;
        // An open circuit fails every further call at once: stop asking.
        if (error instanceof SourceRequestError && error.code === "circuit_open") stop = true;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(CATALOG_CONCURRENCY, names.length) }, worker));

  const loaded = packages.filter((p): p is Record<string, unknown> => Boolean(p));
  if (names.length > 0 && loaded.length === 0) {
    throw lastError instanceof Error
      ? lastError
      : new SourceRequestError({
          message: "DUO-catalogus kon niet worden geladen (package_show binnen de tijdslimiet mislukt)",
          endpoint: `${ckanBase}/package_show`,
          code: "timeout",
        });
  }
  return { packages: loaded, failed: names.length - loaded.length, endpoint: meta.url, loadedAt: Date.now() };
}

/** Lowercase, without accents: "Materiële" and "materiele" compare equal. */
function fold(value: string): string {
  return value.normalize("NFD").replace(/\p{M}+/gu, "").toLowerCase();
}

/**
 * Search terms from a (CKAN-syntax) query: a quoted phrase stays one term, the
 * operators AND/OR/NOT and stray punctuation drop out.
 */
export function catalogQueryTerms(query: string): string[] {
  const terms: string[] = [];
  const re = /"([^"]*)"|(\S+)/g;
  for (const m of query.matchAll(re)) {
    if (m[1] !== undefined) {
      const phrase = fold(m[1]).replace(/\s+/g, " ").trim();
      if (phrase) terms.push(phrase);
      continue;
    }
    const word = m[2];
    if (/^(AND|OR|NOT)$/.test(word)) continue;
    const cleaned = fold(word).replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
    if (cleaned) terms.push(cleaned);
  }
  return [...new Set(terms)];
}

function wholeWord(term: string): RegExp {
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^\\p{L}\\p{N}])${escaped}($|[^\\p{L}\\p{N}])`, "u");
}

/**
 * Score of a package for the terms, or null when one of them is missing. Every term
 * must occur in name, title, notes or tags: as part of a word, so "onderwijs" finds
 * "basisonderwijs", except a term of at most three letters ("vo", "mbo", "ho"),
 * which must be a whole word — as a substring "vo" is in "voor" and "volgens", "ho"
 * in "hoger". Terms in the title weigh most (a whole word more than part of one),
 * then terms in the name.
 */
function scorePackage(pkg: Record<string, unknown>, terms: string[]): number | null {
  const title = fold(str(pkg.title));
  const name = fold(str(pkg.name)).replace(/[_-]+/g, " ");
  const tags = Array.isArray(pkg.tags)
    ? pkg.tags.map((t) => (t && typeof t === "object" ? str((t as { name?: unknown }).name) : str(t))).join(" ")
    : "";
  const haystack = `${title}\n${name}\n${fold(str(pkg.notes))}\n${fold(tags)}`;

  let score = 0;
  for (const term of terms) {
    const word = wholeWord(term);
    const matches = term.length <= 3 ? (text: string) => word.test(text) : (text: string) => text.includes(term);
    if (!matches(haystack)) return null;
    if (matches(title)) {
      score += word.test(title) ? 15 : 10;
    } else if (matches(name)) {
      score += 3;
    }
  }
  return score;
}

export class DuoSource {
  constructor(private readonly config: AppConfig) {}

  private get ckanBase(): string {
    return `${this.config.endpoints.duoDatasets}/api/3/action`;
  }

  /**
   * Search the DUO dataset catalogue.
   *
   * `package_search` (CKAN on Solr) goes first: one request, Solr's relevance and
   * stemming. Since 18 Nov 2026 DUO's Solr core fails to load and every
   * package_search answers HTTP 409 "Search Error"; then, and on a 5xx or a
   * time-out, the catalogue is searched here instead. It is small (57 datasets in
   * November 2026) and `package_list` + `package_show` do not use Solr. Searching
   * locally every time would cost 58 requests on a cold cache instead of one, so
   * it stays the fallback.
   */
  async datasetsCatalog(query: string, rows: number): Promise<{
    items: Array<Record<string, unknown>>;
    total: number;
    endpoint: string;
    params: Record<string, string>;
    access_note?: string;
  }> {
    const endpoint = `${this.ckanBase}/package_search`;
    const params = { q: query, rows: String(rows) };
    try {
      // One retry on a 5xx: the local search is the better second attempt.
      const { data, meta } = await getJson<Record<string, unknown>>(endpoint, { query: params, connector: "duo", retries: 1 });
      const result = (data.result as Record<string, unknown> | undefined) ?? {};
      const items = (result.results as Array<Record<string, unknown>> | undefined) ?? [];
      const total = (result.count as number | undefined) ?? items.length;
      return { items, total, endpoint: meta.url, params };
    } catch (error) {
      if (!isSearchOutage(error)) throw error;
      return this.searchCatalogLocally(query, rows, error as SourceRequestError);
    }
  }

  private async searchCatalogLocally(query: string, rows: number, cause: SourceRequestError) {
    const catalog = await loadCatalog(this.ckanBase);
    const terms = catalogQueryTerms(query);
    const scored = catalog.packages
      .map((pkg) => ({ pkg, score: scorePackage(pkg, terms) }))
      .filter((x): x is { pkg: Record<string, unknown>; score: number } => x.score !== null)
      .sort(
        (a, b) =>
          b.score - a.score ||
          str(b.pkg.metadata_modified).localeCompare(str(a.pkg.metadata_modified)) ||
          str(a.pkg.title).localeCompare(str(b.pkg.title), "nl"),
      );

    const reason = cause.status ? `HTTP ${cause.status}` : cause.code;
    const notes = [
      `De zoekfunctie van DUO (CKAN package_search) heeft een storing (${reason}); daarom is lokaal gezocht in de volledige DUO-catalogus (${catalog.packages.length} datasets via package_list en package_show).`,
      "Lokaal zoeken: alle zoekwoorden moeten voorkomen in naam, titel, beschrijving of tags (hoofdletter- en accentongevoelig; ook als deel van een woord, behalve woorden van hooguit drie letters zoals 'vo' of 'mbo'); treffers in de titel staan bovenaan.",
    ];
    if (catalog.failed > 0) {
      notes.push(
        `Let op: ${catalog.failed} van ${catalog.failed + catalog.packages.length} datasets konden niet worden opgehaald; de resultaten kunnen onvolledig zijn.`,
      );
    }

    return {
      items: scored.slice(0, rows).map((x) => x.pkg),
      total: scored.length,
      endpoint: catalog.endpoint,
      params: { q: query, rows: String(rows), mode: "local-catalog" },
      access_note: notes.join(" "),
    };
  }

  /**
   * Look up the current resource id for a dataset. DUO re-uploads resources, which
   * mints a new id; resolving by name keeps the connector working across those
   * refreshes and falls back to the last known id if the lookup fails.
   *
   * No retries: the known id is a good answer, and during a DUO outage (502/503 on
   * 18-19 Nov 2026) three package_show attempts with back-off only delayed the
   * datastore_search that follows, which has its own retries.
   */
  private async resolveResourceId(resource: SectorResource): Promise<string> {
    try {
      const { data } = await getJson<CkanPackageShow>(`${this.ckanBase}/package_show`, {
        query: { id: resource.packageId },
        connector: "duo",
        retries: 0,
      });
      const resources = data.result?.resources ?? [];
      const match = resources.find(
        (r) => resource.resourceNamePattern.test(str(r.name)) && r.datastore_active === true,
      );
      const id = str(match?.id);
      return id || resource.resourceId;
    } catch {
      return resource.resourceId;
    }
  }

  private async datastoreSearch(args: {
    resourceId: string;
    filters?: Record<string, string | number>;
    q?: string;
    sort?: string;
    limit: number;
    offset?: number;
  }): Promise<{
    records: Array<Record<string, unknown>>;
    total: number;
    endpoint: string;
    params: Record<string, string>;
  }> {
    const params: Record<string, string> = {
      resource_id: args.resourceId,
      limit: String(args.limit),
    };
    if (args.filters && Object.keys(args.filters).length) {
      params.filters = JSON.stringify(args.filters);
    }
    if (args.q?.trim()) params.q = args.q.trim();
    if (args.sort?.trim()) params.sort = args.sort.trim();
    if (args.offset) params.offset = String(args.offset);

    const { data, meta } = await getJson<DatastoreSearchResponse>(
      `${this.ckanBase}/datastore_search`,
      { query: params, connector: "duo", timeoutMs: 20_000 },
    );

    const records = data.result?.records ?? [];
    const total = num(data.result?.total) ?? records.length;
    return { records, total, endpoint: meta.url, params };
  }

  /**
   * Run a datastore query, retrying with the other spellings of a place name.
   *
   * DUO filters server-side on an exact string and spells one municipality more
   * than one way — Den Haag is "'S-GRAVENHAGE" under PLAATSNAAM but
   * "S GRAVENHAGE" (no apostrophe, no hyphen) under GEMEENTENAAM — so the right
   * spelling cannot be known up front. Variants are tried in order, the caller's
   * own spelling first, and the first attempt that returns rows wins. A query
   * that already matches costs exactly one call; only one that finds nothing
   * pays for the retries.
   *
   * Place fields advance in lockstep so a gemeente + plaats pair stays
   * internally consistent instead of mixing spellings of the same city.
   */
  private async datastoreSearchByPlace(args: {
    resourceId: string;
    filters: Record<string, string | number>;
    placeFields: Record<string, string>;
    q?: string;
    sort?: string;
    limit: number;
    offset?: number;
  }): Promise<{
    records: Array<Record<string, unknown>>;
    total: number;
    endpoint: string;
    params: Record<string, string>;
  }> {
    const { placeFields, filters, ...rest } = args;
    const variantsByField = Object.entries(placeFields).map(
      ([field, value]) => [field, placeVariants(value).map((v) => v.toUpperCase())] as const,
    );
    const attempts = Math.max(1, ...variantsByField.map(([, variants]) => variants.length));

    let last: Awaited<ReturnType<typeof this.datastoreSearch>> | undefined;
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      const attemptFilters = { ...filters };
      for (const [field, variants] of variantsByField) {
        attemptFilters[field] = variants[Math.min(attempt, variants.length - 1)];
      }
      last = await this.datastoreSearch({ ...rest, filters: attemptFilters });
      if (last.records.length) return last;
    }
    return last as Awaited<ReturnType<typeof this.datastoreSearch>>;
  }

  async getSchools(args: {
    name?: string;
    municipality?: string;
    place?: string;
    postcode?: string;
    sector?: OnderwijsSector;
    top: number;
    offset?: number;
  }): Promise<{
    items: DuoSchoolItem[];
    total: number;
    endpoint: string;
    params: Record<string, string>;
    access_note?: string;
  }> {
    const sector = args.sector ?? "po";
    const resource = SECTOR_RESOURCES[sector];
    const resourceId = await this.resolveResourceId(resource);

    const filters: Record<string, string | number> = {};
    const postcode = normalizePostcode(args.postcode);
    if (postcode) filters.POSTCODE = postcode;

    const placeFields: Record<string, string> = {};
    if (args.municipality?.trim()) placeFields.GEMEENTENAAM = args.municipality.trim();
    if (args.place?.trim()) placeFields.PLAATSNAAM = args.place.trim();

    const out = await this.datastoreSearchByPlace({
      resourceId,
      filters,
      placeFields,
      q: args.name,
      sort: `${resource.nameField} asc`,
      limit: args.top,
      offset: args.offset,
    });

    const items: DuoSchoolItem[] = out.records.map((row) => {
      const naam = str(row[resource.nameField]) || str(row.INSTELLINGSNAAM);
      const website = str(row.INTERNETADRES);
      const huisnummer = str(row["HUISNUMMER-TOEVOEGING"]);
      return {
        naam,
        instellingscode: str(row.INSTELLINGSCODE),
        vestigingscode: str(row.VESTIGINGSCODE),
        bevoegdGezag: str(row["BEVOEGD GEZAG NUMMER"]),
        onderwijstype: resource.typeField ? str(row[resource.typeField]) : "",
        straat: [str(row.STRAATNAAM), huisnummer].filter(Boolean).join(" "),
        postcode: str(row.POSTCODE),
        plaats: str(row.PLAATSNAAM),
        gemeente: str(row.GEMEENTENAAM),
        gemeentecode: str(row.GEMEENTENUMMER),
        provincie: str(row.PROVINCIE),
        denominatie: str(row.DENOMINATIE),
        telefoon: str(row.TELEFOONNUMMER),
        website,
        url: schoolUrl(website, naam),
      };
    });

    const notes: string[] = [
      `Bron: DUO ${resource.label} (CKAN datastore, dataset '${resource.packageId}'). Per-vestiging records, geen catalogustreffers.`,
    ];
    if (!items.length) {
      notes.push(
        "Geen scholen gevonden. Gemeente/plaats/postcode filteren exact (hoofdletterongevoelig ingevoerd, DUO slaat ze in hoofdletters op); een schoolnaam werkt als vrije zoekterm.",
      );
    }
    if (sector === "po" && args.name && !items.length) {
      notes.push("Tip: probeer sector='vo' voor middelbare scholen.");
    }

    return {
      items,
      total: out.total,
      endpoint: out.endpoint,
      params: { ...out.params, sector },
      access_note: notes.join(" "),
    };
  }

  async getExamResults(args: {
    year?: number;
    school?: string;
    municipality?: string;
    onderwijstype?: string;
    sortByScore?: boolean;
    top: number;
    offset?: number;
  }): Promise<{
    items: DuoExamResultItem[];
    total: number;
    endpoint: string;
    params: Record<string, string>;
    access_note?: string;
  }> {
    const resourceId = await this.resolveResourceId(EXAM_RESOURCE);

    const filters: Record<string, string | number> = {};
    if (args.year) filters.SCHOOLJAAR = args.year;
    const onderwijstype = upper(args.onderwijstype);
    if (onderwijstype) filters["ONDERWIJSTYPE VO"] = onderwijstype;

    const placeFields: Record<string, string> = {};
    if (args.municipality?.trim()) placeFields["GEMEENTENAAM VESTIGING"] = args.municipality.trim();

    const sort = args.sortByScore
      ? "SLAGINGSPERCENTAGE desc"
      : "SCHOOLJAAR desc, SLAGINGSPERCENTAGE desc";

    const out = await this.datastoreSearchByPlace({
      resourceId,
      filters,
      placeFields,
      q: args.school,
      sort,
      limit: args.top,
      offset: args.offset,
    });

    const items: DuoExamResultItem[] = out.records.map((row) => {
      const school = str(row["INSTELLINGSNAAM VESTIGING"]);
      const brinVestiging = str(row.BRINVESTIGINGSNUMMER);
      return {
        school,
        brin: str(row["BRIN NUMMER"]),
        brinVestiging,
        gemeente: str(row["GEMEENTENAAM VESTIGING"]),
        provincie: str(row["PROVINCIE VESTIGING"]),
        onderwijstype: str(row["ONDERWIJSTYPE VO"]),
        schooljaar: num(row.SCHOOLJAAR),
        examenkandidaten: num(row.EXAMENKANDIDATEN),
        geslaagden: num(row.GESLAAGDEN),
        gezakten: num(row.GEZAKTEN),
        slagingspercentage: num(row.SLAGINGSPERCENTAGE),
        gemiddeldSchoolexamen: num(row["GEMIDDELD CIJFER SCHOOLEXAMEN"]),
        gemiddeldCentraalExamen: num(row["GEMIDDELD CIJFER CENTRAAL EXAMEN"]),
        gemiddeldCijferlijst: num(row["GEMIDDELD CIJFER CIJFERLIJST"]),
        url: `https://onderwijsdata.duo.nl/dataset/${EXAM_RESOURCE.packageId}`,
      };
    });

    const outOfRange =
      args.year !== undefined &&
      (args.year < EXAM_YEAR_RANGE.from || args.year > EXAM_YEAR_RANGE.to);

    const notes: string[] = [
      "Bron: DUO 'Slagingspercentages en gemiddelde examencijfers per vestiging' (CKAN datastore). Per-vestiging examenresultaten voortgezet onderwijs.",
      `Dekking: schooljaren ${EXAM_YEAR_RANGE.from} t/m ${EXAM_YEAR_RANGE.to} — dit is de laatste per-vestiging examendataset die DUO machine-leesbaar publiceert.`,
    ];
    if (outOfRange) {
      notes.push(
        `Schooljaar ${args.year} valt buiten de dekking en levert daarom 0 resultaten; kies een jaar tussen ${EXAM_YEAR_RANGE.from} en ${EXAM_YEAR_RANGE.to} of laat 'year' weg.`,
      );
    } else if (!items.length) {
      notes.push(
        "Geen resultaten. Gemeente en onderwijstype (VMBO/HAVO/VWO) filteren exact; een schoolnaam werkt als vrije zoekterm.",
      );
    }

    return {
      items,
      total: out.total,
      endpoint: out.endpoint,
      params: out.params,
      access_note: notes.join(" "),
    };
  }

  async rioSearch(query: string, top: number) {
    const endpoint = `${this.config.endpoints.duoRio}/search`;
    const params = { q: query, limit: String(top) };

    const { data, meta } = await getText(endpoint, { query: params });

    const trimmed = data.trim();
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        const parsed = JSON.parse(trimmed) as Record<string, unknown>;
        const items = (parsed.results as Array<Record<string, unknown>> | undefined) ??
          (Array.isArray((parsed as { items?: unknown[] }).items)
            ? ((parsed as { items: unknown[] }).items as Array<Record<string, unknown>>)
            : []);
        return { items: items.slice(0, top), endpoint: meta.url, params };
      } catch {
        // continue to fallback below
      }
    }

    const fallbackItems: Array<Record<string, unknown>> = [
      {
        id: "rio-api-home",
        name: "RIO API home",
        description: "RIO API returned HTML shell from this host; use linked docs/endpoints",
        url: this.config.endpoints.duoRio,
        query,
      },
      {
        id: "rio-overview",
        name: "DUO open data overview",
        url: "https://duo.nl/open_onderwijsdata/overzicht-open-data.jsp",
        query,
      },
      {
        id: "duo-datasets",
        name: "DUO datasets portal",
        url: "https://onderwijsdata.duo.nl/datasets",
        query,
      },
    ].slice(0, top);

    return { items: fallbackItems, endpoint: meta.url, params };
  }
}

export { uniqBy };
