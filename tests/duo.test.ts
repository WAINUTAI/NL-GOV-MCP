import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearDuoCatalogCache, DuoSource } from "../src/sources/duo.js";
import { clearHttpCache } from "../src/utils/connector-runtime.js";
import { jsonResponse, testConfig } from "./helpers/config.js";

const schoolRow = {
  _id: 1,
  PROVINCIE: "Noord-Brabant",
  "BEVOEGD GEZAG NUMMER": 20091,
  INSTELLINGSCODE: "32JK",
  VESTIGINGSCODE: "32JK00",
  VESTIGINGSNAAM: "Basisschool Franciscus",
  STRAATNAAM: "Kerkstraat",
  "HUISNUMMER-TOEVOEGING": "13",
  POSTCODE: "5041EB",
  PLAATSNAAM: "TILBURG",
  GEMEENTENUMMER: "0855",
  GEMEENTENAAM: "TILBURG",
  DENOMINATIE: "Rooms-Katholiek",
  TELEFOONNUMMER: "0135431234",
  INTERNETADRES: "www.franciscusschool.nl",
};

const examRow = {
  _id: 9104,
  SCHOOLJAAR: 2017,
  "BRIN NUMMER": "18XU",
  BRINVESTIGINGSNUMMER: "18XU01",
  "INSTELLINGSNAAM VESTIGING": "Beatrix College loc. Reeshof",
  "GEMEENTENAAM VESTIGING": "TILBURG",
  "PROVINCIE VESTIGING": "Noord-Brabant",
  "ONDERWIJSTYPE VO": "VMBO",
  EXAMENKANDIDATEN: 84,
  GESLAAGDEN: 84,
  GEZAKTEN: 0,
  SLAGINGSPERCENTAGE: 100.0,
  "GEMIDDELD CIJFER SCHOOLEXAMEN": 6.4,
  "GEMIDDELD CIJFER CENTRAAL EXAMEN": 6.3,
  "GEMIDDELD CIJFER CIJFERLIJST": 6.4,
};

function stubCkan(options: { packageShowFails?: boolean; records?: unknown[]; total?: number } = {}) {
  const fetchMock = vi.fn(async (url: string) => {
    if (url.includes("package_show")) {
      if (options.packageShowFails) return new Response("boom", { status: 404 });
      // CKAN returns the resources of one package per call, so key the fixture
      // on the requested package id the way the real API does.
      const packageId = new URL(url).searchParams.get("id") ?? "";
      const resourcesByPackage: Record<string, Array<Record<string, unknown>>> = {
        adressen_bo: [
          { id: "bestuur-id", name: "Adressen bevoegde gezagen basisonderwijs", datastore_active: true },
          { id: "fresh-id", name: "Alle vestigingen in het basisonderwijs", datastore_active: true },
        ],
        adressen_vo: [
          { id: "vo-bestuur-id", name: "Adressen van besturen in het voortgezet onderwijs", datastore_active: true },
          { id: "vo-id", name: "Adressen van vestigingen in het voortgezet onderwijs", datastore_active: true },
        ],
        "03_voex-v1": [
          { id: "exam-id", name: "Slagingspercentages en gemiddelde examencijfers per vestiging", datastore_active: true },
        ],
      };
      return jsonResponse({
        success: true,
        result: { resources: resourcesByPackage[packageId] ?? [] },
      });
    }
    if (url.includes("datastore_search")) {
      return jsonResponse({
        success: true,
        result: {
          total: options.total ?? 56,
          records: options.records ?? [schoolRow],
        },
      });
    }
    return new Response("not found", { status: 404 });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function datastoreUrl(fetchMock: ReturnType<typeof stubCkan>): URL {
  const call = fetchMock.mock.calls
    .map((c) => (c as unknown as [string])[0])
    .find((u) => u.includes("datastore_search"));
  return new URL(call!);
}

describe("DuoSource.getSchools", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    clearHttpCache();
  });

  it("returns per-school records, not catalogue hits", async () => {
    stubCkan();
    const out = await new DuoSource(testConfig).getSchools({ municipality: "Tilburg", top: 5 });

    expect(out.total).toBe(56);
    expect(out.items[0]).toMatchObject({
      naam: "Basisschool Franciscus",
      instellingscode: "32JK",
      vestigingscode: "32JK00",
      straat: "Kerkstraat 13",
      postcode: "5041EB",
      plaats: "TILBURG",
      gemeente: "TILBURG",
      gemeentecode: "0855",
      denominatie: "Rooms-Katholiek",
      website: "www.franciscusschool.nl",
    });
    expect(out.items[0].url).toBe("https://www.franciscusschool.nl");
  });

  it("uppercases exact filters and passes a name as free text", async () => {
    const fetchMock = stubCkan();
    await new DuoSource(testConfig).getSchools({
      municipality: "tilburg",
      place: "berkel-enschot",
      postcode: "5041 eb",
      name: "Franciscus",
      top: 5,
    });

    const url = datastoreUrl(fetchMock);
    expect(JSON.parse(url.searchParams.get("filters")!)).toEqual({
      GEMEENTENAAM: "TILBURG",
      PLAATSNAAM: "BERKEL-ENSCHOT",
      POSTCODE: "5041EB",
    });
    expect(url.searchParams.get("q")).toBe("Franciscus");
    expect(url.searchParams.get("sort")).toBe("VESTIGINGSNAAM asc");
  });

  it("resolves the current resource id by name", async () => {
    const fetchMock = stubCkan();
    await new DuoSource(testConfig).getSchools({ sector: "po", top: 5 });

    expect(datastoreUrl(fetchMock).searchParams.get("resource_id")).toBe("fresh-id");
  });

  it("falls back to the known resource id when the lookup fails", async () => {
    const fetchMock = stubCkan({ packageShowFails: true });
    await new DuoSource(testConfig).getSchools({ sector: "po", top: 5 });

    expect(datastoreUrl(fetchMock).searchParams.get("resource_id")).toBe(
      "dcc9c9a5-6d01-410b-967f-810557588ba4",
    );
  });

  it("selects the sector-specific dataset and name field", async () => {
    const fetchMock = stubCkan({
      records: [{ ...schoolRow, ONDERWIJSSTRUCTUUR: "HAVO/VWO" }],
    });
    const out = await new DuoSource(testConfig).getSchools({ sector: "vo", top: 5 });

    expect(datastoreUrl(fetchMock).searchParams.get("resource_id")).toBe("vo-id");
    expect(out.items[0].onderwijstype).toBe("HAVO/VWO");
    expect(out.params.sector).toBe("vo");
  });

  it("explains an empty result", async () => {
    stubCkan({ records: [], total: 0 });
    const out = await new DuoSource(testConfig).getSchools({ municipality: "Nergenshuizen", top: 5 });

    expect(out.items).toHaveLength(0);
    expect(out.access_note).toContain("Geen scholen gevonden");
  });
});

describe("DuoSource.getExamResults", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    clearHttpCache();
  });

  it("returns per-school exam results with parsed numbers", async () => {
    stubCkan({ records: [examRow], total: 23 });
    const out = await new DuoSource(testConfig).getExamResults({ municipality: "Tilburg", top: 5 });

    expect(out.total).toBe(23);
    expect(out.items[0]).toMatchObject({
      school: "Beatrix College loc. Reeshof",
      brin: "18XU",
      brinVestiging: "18XU01",
      gemeente: "TILBURG",
      onderwijstype: "VMBO",
      schooljaar: 2017,
      examenkandidaten: 84,
      geslaagden: 84,
      slagingspercentage: 100,
      gemiddeldCentraalExamen: 6.3,
    });
    expect(out.access_note).toContain("2013 t/m 2017");
  });

  it("sorts by pass rate when asked and filters exactly", async () => {
    const fetchMock = stubCkan({ records: [examRow], total: 1 });
    await new DuoSource(testConfig).getExamResults({
      municipality: "tilburg",
      onderwijstype: "vwo",
      year: 2017,
      sortByScore: true,
      top: 5,
    });

    const url = datastoreUrl(fetchMock);
    expect(JSON.parse(url.searchParams.get("filters")!)).toEqual({
      SCHOOLJAAR: 2017,
      "GEMEENTENAAM VESTIGING": "TILBURG",
      "ONDERWIJSTYPE VO": "VWO",
    });
    expect(url.searchParams.get("sort")).toBe("SLAGINGSPERCENTAGE desc");
  });

  it("explains a school year outside the dataset coverage instead of failing", async () => {
    stubCkan({ records: [], total: 0 });
    const out = await new DuoSource(testConfig).getExamResults({ year: 2024, top: 5 });

    expect(out.items).toHaveLength(0);
    expect(out.access_note).toContain("Schooljaar 2024 valt buiten de dekking");
  });

  it("sorts newest school year first by default", async () => {
    const fetchMock = stubCkan({ records: [examRow], total: 1 });
    await new DuoSource(testConfig).getExamResults({ top: 5 });

    expect(datastoreUrl(fetchMock).searchParams.get("sort")).toBe(
      "SCHOOLJAAR desc, SLAGINGSPERCENTAGE desc",
    );
  });
});

/* ------------------------------------------------------------------ */
/*  duo_datasets_search: package_search, local fallback                */
/* ------------------------------------------------------------------ */

/** DUO's package_search answer since 18 Nov 2026 (shortened): Solr cannot load its Lucene 8 index. */
const SOLR_SEARCH_ERROR = {
  help: "https://onderwijsdata.duo.nl/api/3/action/help_show?name=package_search",
  error: {
    __type: "Search Error",
    message:
      "Search error: 'SOLR returned an error running query: {...} Error: SolrError('Solr responded with an error (HTTP 500): [Reason: SolrCore \\'ckan\\' is not available due to init failure: Format version is not supported ...]')'",
  },
  success: false,
};

/** Catalogue packages as package_show returns them (trimmed to the fields that matter). */
const catalogPackages: Array<Record<string, unknown>> = [
  {
    name: "03_voex-v1",
    title: "Slagingspercentages en gemiddelde examencijfers per vestiging",
    notes: "Examenkandidaten, geslaagden, gezakten, slagingspercentages en gemiddelde cijfers per vestiging in het vo.",
    tags: [{ name: "Leerlingen" }],
    metadata_modified: "2025-01-10T10:00:00",
    num_resources: 1,
    resources: [{ id: "exam-id", name: "Slagingspercentages en gemiddelde examencijfers per vestiging" }],
  },
  {
    name: "04_voex-v1",
    title: "Aantal afgenomen examens en gemiddelde examencijfers per vak per vestiging",
    notes: "## Inleiding\r\nInzicht geven in de gemiddelde examencijfers per vak. VO-scholen.",
    tags: [{ name: "Leerlingen" }],
    metadata_modified: "2025-02-10T10:00:00",
  },
  {
    name: "instromende-mbo-studenten",
    title: "Instromende mbo-studenten",
    notes: "## Inleiding\r\nDe leerlingengegevens zijn volgens 1-cijferbestand; examen en diploma.",
    tags: [{ name: "Leerlingen" }],
    metadata_modified: "2026-10-01T10:00:00",
  },
  {
    name: "adressen_vo",
    title: "Adressen van instellingen, vestigingen en besturen in het voortgezet onderwijs",
    notes: "## Inleiding\r\nDeze readme.md hoort bij de volgende bestanden",
    tags: [{ name: "Scholen en adressen" }],
    metadata_modified: "2026-11-02T15:12:57",
  },
  {
    name: "mibek_bo_en_sbo",
    title: "Materiele instandhouding bo en sbo",
    notes: "## Mibek\r\nMateriële Instandhouding bo en sbo, bekostiging per school.",
    tags: [{ name: "Bekostiging" }],
    metadata_modified: "2026-03-01T10:00:00",
  },
  {
    name: "pogemeente",
    title: "Leerlingen po per gemeente",
    notes: "## Leerlingen_PO_gemeente\r\nLeerlingen po per gemeente, met adressen van scholen.",
    tags: [{ name: "Gemeente" }, { name: "Scholen en adressen" }],
    metadata_modified: "2026-09-01T10:00:00",
  },
];

function stubCatalog(options: { search?: () => Response; failShow?: string[] } = {}) {
  const fetchMock = vi.fn(async (url: string) => {
    const u = new URL(url);
    if (u.pathname.endsWith("/package_search")) {
      return options.search ? options.search() : jsonResponse(SOLR_SEARCH_ERROR, 409);
    }
    if (u.pathname.endsWith("/package_list")) {
      return jsonResponse({ success: true, result: catalogPackages.map((p) => p.name) });
    }
    if (u.pathname.endsWith("/package_show")) {
      const id = u.searchParams.get("id") ?? "";
      if (options.failShow?.includes(id)) return new Response("not found", { status: 404 });
      const pkg = catalogPackages.find((p) => p.name === id);
      return pkg ? jsonResponse({ success: true, result: pkg }) : new Response("not found", { status: 404 });
    }
    return new Response("not found", { status: 404 });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function calledActions(fetchMock: ReturnType<typeof stubCatalog>): string[] {
  return fetchMock.mock.calls.map((c) => new URL((c as unknown as [string])[0]).pathname.split("/").pop() ?? "");
}

describe("DuoSource.datasetsCatalog", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    clearHttpCache();
    clearDuoCatalogCache();
  });

  it("uses package_search while it works", async () => {
    const fetchMock = stubCatalog({
      search: () => jsonResponse({ success: true, result: { count: 41, results: [catalogPackages[0]] } }),
    });
    const out = await new DuoSource(testConfig).datasetsCatalog("examen", 5);

    expect(out.total).toBe(41);
    expect(out.items[0].name).toBe("03_voex-v1");
    expect(out.access_note).toBeUndefined();
    expect(calledActions(fetchMock)).toEqual(["package_search"]);
  });

  it("searches the catalogue locally when package_search answers a Solr Search Error (409)", async () => {
    const fetchMock = stubCatalog();
    const out = await new DuoSource(testConfig).datasetsCatalog("examen", 5);

    expect(calledActions(fetchMock).filter((a) => a === "package_show")).toHaveLength(catalogPackages.length);
    // Title hits first (equal hits: most recently modified first); the mbo dataset
    // only mentions "examen" in its notes, although it is the newest.
    expect(out.items.map((p) => p.name)).toEqual(["04_voex-v1", "03_voex-v1", "instromende-mbo-studenten"]);
    expect(out.total).toBe(3);
    expect(out.params).toMatchObject({ q: "examen", mode: "local-catalog" });
    expect(out.access_note).toContain("storing (HTTP 409)");
    expect(out.access_note).toContain("lokaal gezocht");
    // Same record shape as package_search: the whole CKAN package.
    expect(out.items[1]).toEqual(catalogPackages[0]);
  });

  it("requires every word and matches a short word only as a whole word", async () => {
    stubCatalog();
    const out = await new DuoSource(testConfig).datasetsCatalog("examen vo", 10);

    // "vo" is a word in both voex datasets, but only part of "volgens" in the mbo one.
    expect(out.items.map((p) => p.name)).toEqual(["04_voex-v1", "03_voex-v1"]);
  });

  it("ignores case and accents, and ranks a title hit above a tag or notes hit", async () => {
    stubCatalog();
    const accents = await new DuoSource(testConfig).datasetsCatalog("MATERIËLE", 10);
    expect(accents.items.map((p) => p.name)).toEqual(["mibek_bo_en_sbo"]);

    const adressen = await new DuoSource(testConfig).datasetsCatalog("adressen", 10);
    expect(adressen.items.map((p) => p.name)).toEqual(["adressen_vo", "pogemeente"]);
  });

  it("keeps a quoted phrase together and drops CKAN operators", async () => {
    stubCatalog();
    const out = await new DuoSource(testConfig).datasetsCatalog('"per gemeente" AND leerlingen', 10);
    expect(out.items.map((p) => p.name)).toEqual(["pogemeente"]);
  });

  it("loads the catalogue once and serves later searches from memory", async () => {
    const fetchMock = stubCatalog();
    const duo = new DuoSource(testConfig);
    await duo.datasetsCatalog("examen", 5);
    const callsAfterFirst = fetchMock.mock.calls.length;
    await duo.datasetsCatalog("adressen", 5);

    // The second search costs only its own (failing) package_search.
    expect(calledActions(fetchMock).slice(callsAfterFirst)).toEqual(["package_search"]);
  });

  it("also falls back on a 5xx from package_search", async () => {
    stubCatalog({ search: () => new Response("Bad Gateway", { status: 502 }) });
    const out = await new DuoSource(testConfig).datasetsCatalog("adressen", 5);

    expect(out.items.length).toBeGreaterThan(0);
    expect(out.access_note).toContain("HTTP 502");
  });

  it("says so when part of the catalogue could not be loaded", async () => {
    stubCatalog({ failShow: ["adressen_vo"] });
    const out = await new DuoSource(testConfig).datasetsCatalog("adressen", 5);

    expect(out.items.map((p) => p.name)).toEqual(["pogemeente"]);
    expect(out.access_note).toContain("1 van 6 datasets konden niet worden opgehaald");
  });

  it("does not fall back on a client error that is not a search outage", async () => {
    stubCatalog({ search: () => jsonResponse({ success: false, error: { __type: "Validation Error" } }, 400) });
    await expect(new DuoSource(testConfig).datasetsCatalog("x", 5)).rejects.toMatchObject({ status: 400 });
  });

  it("returns an empty result, not an error, when no dataset matches", async () => {
    stubCatalog();
    const out = await new DuoSource(testConfig).datasetsCatalog("xyzzyqq", 5);
    expect(out.items).toEqual([]);
    expect(out.total).toBe(0);
  });
});
