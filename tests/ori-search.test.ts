import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { loadConfig } from "../src/config.js";
import { createServer } from "../src/server.js";
import { OriSource, oriFailureHint, prepareOriQuery, resolveOriOrganization, toOriItem, type OriSourceEntry } from "../src/sources/ori.js";
import { clearHttpCache } from "../src/utils/connector-runtime.js";
import { SourceRequestError } from "../src/utils/http.js";

const config = loadConfig();
const NOW = new Date("2026-11-19T10:00:00Z");

/** Entries of GET /api/sources as the live list has them (November 2026). */
const SOURCES: OriSourceEntry[] = [
  { key: "all_ibabs", label: "Alle iBabs-bronnen", supplier: "ibabs", organizationType: "verzameling", implemented: true, isAggregate: true },
  { key: "delft", label: "Delft", supplier: "notubiz", organizationType: "gemeente", implemented: true },
  { key: "den_haag", label: "Den Haag", supplier: "notubiz", organizationType: "gemeente", implemented: true },
  { key: "den_bosch", label: "Den Bosch", supplier: "notubiz", organizationType: "gemeente", implemented: true },
  { key: "leidschendam-voorburg", label: "Leidschendam Voorburg", supplier: "ibabs", organizationType: "gemeente", implemented: true },
  { key: "utrecht", label: "Utrecht", supplier: "ibabs", organizationType: "gemeente", implemented: true },
  { key: "provincie-utrecht", label: "Provincie Utrecht", supplier: "gemeenteoplossingen", organizationType: "provincie", implemented: true },
  { key: "noord-holland", label: "Noord Holland", supplier: "ibabs", organizationType: "provincie", implemented: true },
  { key: "provincie_limburg", label: "Limburg", supplier: "ibabs", organizationType: "provincie", implemented: true },
  { key: "waterschap_limburg", label: "Limburg", supplier: "ibabs", organizationType: "waterschap", implemented: true },
  { key: "hoogheemraadschap_van_delfland", label: "Hoogheemraadschap Van Delfland", supplier: "ibabs", organizationType: "waterschap", implemented: true },
  { key: "gelderland", label: "Gelderland", supplier: "notubiz", organizationType: "provincie", implemented: false },
];

/** GET /api/search?query=parkeerbeleid&organization=delft&sort=relevance, as ORI answered it (two results kept). */
const DELFT_SEARCH = {
  results: [
    {
      entityId: "meeting:notubiz:gemeente:delft:1431203",
      organization: "Delft",
      entityType: "Meeting",
      entityTypeLabel: "Vergadering",
      date: "12 november 2026",
      sortDate: "2026-11-12T18:00:00Z",
      title: "Vergadering 2026-11-12 19:00:00",
      summary: "uit de pot betaalbare woning om een brand te maken voor het parkeerbeleid, terwijl we sowieso een brand gaan maken voor het parkeerbeleid. Waarom",
      summaryHtml: "uit de pot betaalbare woning om een brand te maken voor het <b>parkeerbeleid</b>, terwijl we sowieso een brand gaan maken voor het <b>parkeerbeleid</b>. Waarom",
    },
    {
      entityId: "document:notubiz:gemeente:delft:17299426",
      organization: "Delft",
      entityType: "Document",
      entityTypeLabel: "Document",
      date: "8 september 2026",
      sortDate: "2026-09-08T17:30:00Z",
      title: "Rapport Rekenkamer - Parkeerbeleid Delft",
      summary: "Rekenkameronderzoek Parkeerbeleid Delft Juli 2026",
      summaryHtml: "Rekenkameronderzoek <b>Parkeerbeleid</b> Delft Juli 2026",
      downloadUrl: "https://fsn1.your-objectstorage.com/woozi-dev/documents/notubiz/gemeente/delft/17299426/1-2026-09-29T11_42_31/Rapport Rekenkamer - Parkeerbeleid Delft.pdf",
      matchedPage: 1,
      pageCount: 40,
      sourcePageCount: 46,
      previewImageUrl: "https://fsn1.your-objectstorage.com/woozi-dev/pdf-pages-v4/document:notubiz:gemeente:delft:17299426/1.jpg",
    },
  ],
  totalCount: 858,
  totalIsApproximate: true,
  reachableCount: 6,
  hasMore: true,
};

/** A national search mixing the three kinds of organisation, one dated after today (as ORI has them). */
const MIXED_SEARCH = {
  results: [
    {
      entityId: "document:ibabs:gemeente:teylingen:3b3eab43-2f3e-4c29-aa82-049d22e98579",
      organization: "Teylingen",
      entityType: "Document",
      entityTypeLabel: "Document",
      date: "17 februari 2027",
      sortDate: "2027-02-17T19:00:00Z",
      title: "Raadsbrief - 1034915 Ondertekening convenant Netbewust bouwen regio Holland Rijnland",
      summary: "benutten, willen deze partijen woningbouw mogelijk blijven maken.",
      downloadUrl: "https://fsn1.your-objectstorage.com/woozi-dev/documents/ibabs/gemeente/teylingen/3b3eab43-2f3e-4c29-aa82-049d22e98579/v0/Raadsbrief.pdf",
      matchedPage: 1,
      pageCount: 2,
    },
    {
      entityId: "document:notubiz:provincie:zuid_holland:17738001",
      organization: "Zuid Holland",
      entityType: "Document",
      entityTypeLabel: "Document",
      date: "18 november 2026",
      sortDate: "2026-11-18T00:00:00Z",
      title: "Gebiedsvisie Barrepolder d.d. 19 oktober 2026",
      summary: "in economie, energie en klimaat en biedt ruimte voor verduurzaming",
      downloadUrl: "https://fsn1.your-objectstorage.com/woozi-dev/documents/notubiz/provincie/zuid_holland/17738001/1/Gebiedsvisie.pdf",
    },
    {
      entityId: "motion:ibabs:waterschap:de-dommel:5f0c1b2a-0000-4000-8000-000000000001",
      organization: "De Dommel",
      entityType: "Motion",
      entityTypeLabel: "Motie",
      date: "2 oktober 2026",
      sortDate: "2026-10-02T15:00:00Z",
      title: "Motie klimaatadaptatie",
      summary: "verzoekt het dagelijks bestuur klimaat",
    },
  ],
  totalCount: 509000,
  totalIsApproximate: true,
  reachableCount: 324,
  hasMore: true,
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

/** Routes GET /api/sources and GET /api/search; records every request. */
function mockOri(search: (url: URL) => Response, sources: () => Response = () => json({ sources: SOURCES })) {
  const calls: URL[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      calls.push(url);
      if (url.hostname !== "openraadsinformatie.nl") return new Response("not found", { status: 404 });
      if (url.pathname === "/api/sources") return sources();
      if (url.pathname === "/api/search") return search(url);
      return json({ code: "route_not_found" }, 404);
    }),
  );
  const searches = () => calls.filter((u) => u.pathname === "/api/search");
  return { calls, searches };
}

beforeEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  clearHttpCache();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("resolveOriOrganization", () => {
  const key = (input: string, layer?: "gemeente" | "provincie" | "waterschap") => resolveOriOrganization(SOURCES, input, layer).entry?.key;

  it("matches names however they are spelled", () => {
    expect(key("Delft")).toBe("delft");
    expect(key("Gemeente Delft")).toBe("delft");
    expect(key("Den Haag")).toBe("den_haag");
    expect(key("'s-Gravenhage")).toBe("den_haag");
    expect(key("'s-Hertogenbosch")).toBe("den_bosch");
    expect(key("Leidschendam-Voorburg")).toBe("leidschendam-voorburg");
    expect(key("Provincie Noord-Holland")).toBe("noord-holland");
    expect(key("Hoogheemraadschap van Delfland")).toBe("hoogheemraadschap_van_delfland");
    expect(key("Delfland", "waterschap")).toBe("hoogheemraadschap_van_delfland");
    expect(key("den_haag")).toBe("den_haag");
  });

  it("takes the gemeente for a shared name and names the others, unless a kind is given", () => {
    const utrecht = resolveOriOrganization(SOURCES, "Utrecht");
    expect(utrecht.entry?.key).toBe("utrecht");
    expect(utrecht.alternatives.map((s) => s.key)).toEqual(["provincie-utrecht"]);
    expect(key("Utrecht", "provincie")).toBe("provincie-utrecht");
    expect(key("Provincie Utrecht")).toBe("provincie-utrecht");
    expect(key("Limburg")).toBe("provincie_limburg");
    expect(key("Waterschap Limburg")).toBe("waterschap_limburg");
  });

  it("never resolves to an aggregate, and suggests similar names when nothing matches", () => {
    expect(key("Alle iBabs-bronnen")).toBeUndefined();
    const none = resolveOriOrganization(SOURCES, "Leidschendam");
    expect(none.entry).toBeUndefined();
    expect(none.suggestions.map((s) => s.key)).toEqual(["leidschendam-voorburg"]);
    const otherKind = resolveOriOrganization(SOURCES, "Delft", "provincie");
    expect(otherKind.entry).toBeUndefined();
    expect(otherKind.alternatives.map((s) => s.key)).toEqual(["delft"]);
  });
});

describe("prepareOriQuery", () => {
  it("keeps words and phrases", () => {
    expect(prepareOriQuery('parkeren "sociale huurwoningen"')).toEqual({ query: 'parkeren "sociale huurwoningen"', notes: [] });
  });

  it("takes out the syntax ORI does not know, and says so", () => {
    const or = prepareOriQuery("OV OR fietsen");
    expect(or.query).toBe("OV fietsen");
    expect(or.notes.join(" ")).toContain("OR kent ORI niet");
    const not = prepareOriQuery("OV NOT Stadsregio -tram");
    expect(not.query).toBe("OV");
    expect(not.notes.join(" ")).toContain("'Stadsregio', 'tram' is uit de zoekterm weggelaten");
    const prefix = prepareOriQuery("parkeer* AND beleid");
    expect(prefix.query).toBe("parkeer beleid");
    expect(prefix.notes.join(" ")).toContain("woorddeel");
    const slop = prepareOriQuery('"motie vreemd"~10');
    expect(slop.query).toBe('"motie vreemd"');
    expect(slop.notes.join(" ")).toContain("Nabijheid");
    expect(prepareOriQuery('"open data').query).toBe("open data");
  });
});

describe("toOriItem", () => {
  it("maps a search result, links a document to its file and a meeting to its ORI page", () => {
    const [meeting, document] = DELFT_SEARCH.results.map((r) => toOriItem(r, NOW.getTime()));
    expect(document).toEqual({
      id: "document:notubiz:gemeente:delft:17299426",
      title: "Rapport Rekenkamer - Parkeerbeleid Delft",
      type: "Document",
      type_label: "Document",
      organization: "Delft",
      organization_type: "gemeente",
      source_system: "Notubiz",
      publishedAt: "2026-09-08T17:30:00Z",
      date_label: "8 september 2026",
      url: new URL(DELFT_SEARCH.results[1].downloadUrl!).href,
      page_url: "https://openraadsinformatie.nl/?view=document%3Anotubiz%3Agemeente%3Adelft%3A17299426",
      download_url: new URL(DELFT_SEARCH.results[1].downloadUrl!).href,
      matched_page: 1,
      page_count: 40,
      snippet: "Rekenkameronderzoek Parkeerbeleid Delft Juli 2026",
    });
    expect(meeting.url).toBe("https://openraadsinformatie.nl/?view=meeting%3Anotubiz%3Agemeente%3Adelft%3A1431203");
    expect(meeting.download_url).toBeUndefined();
    expect(meeting.type_label).toBe("Vergadering");
  });

  it("marks a date after today (Dutch calendar day), not a later hour of today", () => {
    expect(toOriItem({ entityId: "document:x:gemeente:y:1", sortDate: "2026-11-20T00:30:00Z" }, NOW.getTime()).future_date).toBe(true);
    expect(toOriItem({ entityId: "document:x:gemeente:y:1", sortDate: "2026-11-19T21:00:00Z" }, NOW.getTime()).future_date).toBeUndefined();
  });
});

describe("OriSource.search", () => {
  it("scopes to the organisation's source key and maps the results and total", async () => {
    const { searches } = mockOri(() => json(DELFT_SEARCH));
    const out = await new OriSource(config).search({ query: "parkeerbeleid", rows: 20, gemeente: "Delft" });

    expect(searches()).toHaveLength(1);
    const params = Object.fromEntries(searches()[0].searchParams);
    expect(params).toEqual({ query: "parkeerbeleid", organization: "delft", sort: "relevance", limit: "20" });
    expect(out.items).toHaveLength(2);
    expect(out.total).toBe(858);
    expect(out.total_is_approximate).toBe(true);
    expect(out.scope_label).toBe("Gemeente Delft");
    expect(out.access_note).toContain("Het totaal (858) is een schatting van ORI.");
    expect(out.params).toMatchObject({ query: "parkeerbeleid", organization: "delft", gemeente: "Delft", bestuurslaag: "gemeente", match: "all" });
  });

  it("does not search when ORI has no source for the name, and says what it does have", async () => {
    const { searches } = mockOri(() => json(DELFT_SEARCH));
    const out = await new OriSource(config).search({ query: "parkeren", rows: 5, gemeente: "Leidschendam" });

    expect(searches()).toHaveLength(0);
    expect(out.no_index).toBe(true);
    expect(out.items).toEqual([]);
    expect(out.access_note).toContain("ORI heeft geen bron voor 'Leidschendam', dus er is niet gezocht.");
    expect(out.access_note).toContain("Gemeente Leidschendam Voorburg");
  });

  it("filters one page of 100 hits on the kind in the entity id when only bestuurslaag is given", async () => {
    const { searches } = mockOri(() => json(MIXED_SEARCH));
    const out = await new OriSource(config).search({ query: "klimaat", rows: 20, bestuurslaag: "provincie" });

    expect(searches()[0].searchParams.get("limit")).toBe("100");
    expect(searches()[0].searchParams.get("organization")).toBeNull();
    expect(out.items.map((x) => x.organization)).toEqual(["Zuid Holland"]);
    expect(out.total).toBeNull();
    expect(out.scope_label).toBe("alle provincies");
    expect(out.access_note).toContain("ORI kan niet op bestuurslaag filteren: van de eerste 3 treffers zijn de 1 van provincies genomen");
  });

  it("sorts on date with today as the end date, unless date_to is given", async () => {
    const { searches } = mockOri(() => json({ ...MIXED_SEARCH, totalIsApproximate: false, totalCount: 3 }));
    const source = new OriSource(config);
    const out = await source.search({ query: "begroting", rows: 5, sort: "date_newest" });
    expect(Object.fromEntries(searches()[0].searchParams)).toEqual({ query: "begroting", sort: "date_desc", dateTo: "2026-11-19", limit: "5" });
    expect(out.access_note).toContain("Stukken met een datum na vandaag");
    expect(out.access_note).not.toContain("schatting");

    await source.search({ query: "begroting", rows: 5, sort: "date_newest", date_from: "2026-01-01", date_to: "2027-12-31" });
    expect(searches()[1].searchParams.get("dateFrom")).toBe("2026-01-01");
    expect(searches()[1].searchParams.get("dateTo")).toBe("2027-12-31");
  });

  it("reports match='any', rows above 100 and an unknown bestuurslaag instead of ignoring them", async () => {
    const { searches } = mockOri(() => json(DELFT_SEARCH));
    const out = await new OriSource(config).search({ query: "parkeren fietsen", rows: 150, match: "any", bestuurslaag: "stadsdeel" });

    expect(searches()[0].searchParams.get("limit")).toBe("100");
    expect(out.access_note).toContain("match='any' kent ORI niet meer");
    expect(out.access_note).toContain("rows is 100 geworden");
    expect(out.access_note).toContain("bestuurslaag 'stadsdeel' is niet toegepast");
  });

  it("does not search for an impossible period, and refuses a search without words or organisation", async () => {
    const { calls } = mockOri(() => json(DELFT_SEARCH));
    const source = new OriSource(config);
    const out = await source.search({ query: "parkeren", rows: 5, date_from: "2026-05-01", date_to: "2026-01-01" });
    expect(out.total).toBe(0);
    expect(out.access_note).toContain("ligt na date_to");
    await expect(source.search({ query: "NOT parkeren", rows: 5 })).rejects.toThrow("geen zoekterm");
    expect(calls).toHaveLength(0);
  });

  it("browses an organisation without a query", async () => {
    const { searches } = mockOri(() => json(DELFT_SEARCH));
    await new OriSource(config).search({ query: "", rows: 5, gemeente: "Den Haag" });
    expect(Object.fromEntries(searches()[0].searchParams)).toEqual({ organization: "den_haag", sort: "relevance", limit: "5" });
  });

  it("fails, rather than searching everywhere, when the organisation list cannot be loaded", async () => {
    const { searches } = mockOri(() => json(DELFT_SEARCH), () => json({ error: "boom" }, 404));
    await expect(new OriSource(config).search({ query: "parkeren", rows: 5, gemeente: "Delft" })).rejects.toBeInstanceOf(SourceRequestError);
    expect(searches()).toHaveLength(0);
  });
});

describe("oriFailureHint", () => {
  it("names the cause of a failure", () => {
    const err = (status: number, code: SourceRequestError["code"] = "http_error") => new SourceRequestError({ message: "x", endpoint: "https://openraadsinformatie.nl/api/search", code, status });
    expect(oriFailureHint(err(503))).toContain("zonder aanhalingstekens");
    expect(oriFailureHint(err(504))).toContain("minder of specifiekere woorden");
    expect(oriFailureHint(err(429, "rate_limited"))).toContain("60 verzoeken per minuut");
    expect(oriFailureHint(new Error("x"))).toBeUndefined();
  });
});

describe("ori_search tool", () => {
  async function withClient<T>(run: (client: Client) => Promise<T>): Promise<T> {
    const server = createServer();
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "ori-test", version: "1.0.0" });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    try {
      return await run(client);
    } finally {
      await client.close();
      await server.close();
    }
  }

  async function callTool(args: Record<string, unknown>): Promise<Record<string, any>> {
    return withClient(async (client) => {
      const result = (await client.callTool({ name: "ori_search", arguments: args })) as { content: Array<{ type: string; text: string }> };
      return JSON.parse(result.content[0].text) as Record<string, any>;
    });
  }

  it("returns records with title, date, link, passage and the total", async () => {
    mockOri(() => json(DELFT_SEARCH));
    const payload = await callTool({ query: "parkeerbeleid", gemeente: "Delft", rows: 5 });

    expect(payload.summary).toBe("2 ORI resultaten — Gemeente Delft (van ongeveer 858 treffers)");
    const [meeting, doc] = payload.records;
    expect(meeting).toMatchObject({ source_name: "ori", title: "Vergadering 2026-11-12 19:00:00", date: "2026-11-12T18:00:00Z" });
    expect(meeting.canonical_url).toBe("https://openraadsinformatie.nl/?view=meeting%3Anotubiz%3Agemeente%3Adelft%3A1431203");
    expect(doc.canonical_url).toBe("https://fsn1.your-objectstorage.com/woozi-dev/documents/notubiz/gemeente/delft/17299426/1-2026-09-29T11_42_31/Rapport%20Rekenkamer%20-%20Parkeerbeleid%20Delft.pdf");
    expect(doc.snippet).toBe("Rekenkameronderzoek Parkeerbeleid Delft Juli 2026");
    expect(doc.data.snippet).toBeUndefined();
    expect(doc.data.id).toBe("document:notubiz:gemeente:delft:17299426");
    expect(payload.provenance.total_results).toBe(858);
    expect(payload.provenance.endpoint).toContain("https://openraadsinformatie.nl/api/search?");
  });

  it("passes search syntax on as typed, so an operator is reported instead of searched as a word", async () => {
    const { searches } = mockOri(() => json({ results: [], totalCount: 0, totalIsApproximate: false }));
    const payload = await callTool({ query: "OV OR fietsen", gemeente: "Delft" });
    expect(searches()[0].searchParams.get("query")).toBe("OV fietsen");
    expect(payload.access_note).toContain("OR kent ORI niet");
    expect(payload.access_note).toContain("Geen ORI-resultaten voor 'OV fietsen' in Gemeente Delft");

    await callTool({ query: '"sociale woningbouw"', gemeente: "Delft" });
    expect(searches()[1].searchParams.get("query")).toBe('"sociale woningbouw"');
  });

  it("rejects a malformed or impossible date before searching", async () => {
    await withClient(async (client) => {
      const malformed = (await client.callTool({ name: "ori_search", arguments: { query: "parkeren", date_from: "8 juli 2026" } })) as { isError?: boolean; content: Array<{ text: string }> };
      expect(malformed.isError).toBe(true);
      expect(malformed.content[0].text).toContain("YYYY-MM-DD");
      const impossible = (await client.callTool({ name: "ori_search", arguments: { query: "parkeren", date_to: "2026-02-30" } })) as { isError?: boolean; content: Array<{ text: string }> };
      expect(impossible.isError).toBe(true);
      expect(impossible.content[0].text).toContain("existing date");
    });
  });

  it("returns invalid_input for a query that is only syntax", async () => {
    mockOri(() => json(DELFT_SEARCH));
    const payload = await callTool({ query: "NOT parkeren" });
    expect(payload.error).toBe("invalid_input");
  });

  it("returns an error, not an empty success, when ORI fails", async () => {
    mockOri(() => json({ code: "search_busy", error: "bezet" }, 503));
    const payload = await callTool({ query: '"motie vreemd aan de orde"', gemeente: "Delft" });

    expect(payload.error).toBe("http_error");
    expect(payload.records).toBeUndefined();
    expect(payload.suggestion).toContain("geen leeg resultaat");
  });
});
