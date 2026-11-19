import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { registerTools } from "../src/tools.js";
import { detectDnbIntent, extractVerkiezingAsk, extractVerkiezingHint } from "../src/router/intents.js";
import { VerkiezingsuitslagenSource } from "../src/sources/verkiezingsuitslagen.js";
import { clearHttpCache } from "../src/utils/connector-runtime.js";
import { appCache } from "../src/cache.js";
import { htmlResponse, jsonResponse, testConfig } from "./helpers/config.js";

/* ------------------------------------------------------------------ */
/*  Elections at the level the question asks (municipality, province, */
/*  country) and of the kind and year it names; DNB statistics.        */
/* ------------------------------------------------------------------ */

type Handler = (args: Record<string, unknown>) => Promise<{ content: Array<{ type: string; text: string }> }>;
const tools = new Map<string, { schema: Record<string, { parse: (v: unknown) => unknown }>; handler: Handler }>();
registerTools({
  registerTool(name: string, cfg: { inputSchema?: Record<string, { parse: (v: unknown) => unknown }> }, handler: Handler) {
    tools.set(name, { schema: cfg.inputSchema ?? {}, handler });
  },
} as unknown as McpServer);

async function ask(args: Record<string, unknown>): Promise<Record<string, any>> {
  const tool = tools.get("nl_gov_ask")!;
  const parsed: Record<string, unknown> = {};
  for (const [key, schema] of Object.entries(tool.schema)) parsed[key] = schema.parse(args[key]);
  const out = await tool.handler(parsed);
  return JSON.parse(out.content[0].text);
}

let requests: URL[] = [];
function mockFetch(route: (url: URL) => Response | undefined) {
  requests = [];
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    requests.push(url);
    return route(url) ?? new Response("not found", { status: 404 });
  }));
}

beforeEach(() => {
  clearHttpCache();
  appCache.clear();
  vi.stubEnv("DSO_API_KEY", "");
  vi.stubEnv("OVERHEID_API_KEY", "");
  vi.stubEnv("KNMI_API_KEY", "");
  vi.stubEnv("GEHOORD_KEY", "");
  vi.stubEnv("DNB_API_KEY", "");
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

/* ------------------------------------------------------------------ */
/*  A small Kiesraad databank                                          */
/* ------------------------------------------------------------------ */

const NAMES: Record<string, string> = { GR: "Gemeenteraad", TK: "Tweede Kamer", PS: "Provinciale Staten", WS: "Waterschap", EP: "Europees Parlement" };

function overview(codes: string[]): string {
  return codes
    .map((code) => `<a href="/verkiezingen/detail/${code}"><span class="verkiezingsnaam">${NAMES[code.slice(0, 2)]}</span><span class="datum">${code.slice(2)}</span></a>`)
    .join("\n");
}

const PAGE_1 = ["GR20260318", "TK20251029", "PS20230315", "WS20230315", "GR20221123"];
const PAGE_2 = ["GR20220316", "PS20190320", "TK20170315"];

/** Region ids: one region per id, at one level. */
const REGIONS: Record<string, { name: string; group: string }> = {
  "10": { name: "Utrecht", group: "Provincie" },
  "11": { name: "Noord-Brabant", group: "Provincie" },
  "20": { name: "Utrecht", group: "Gemeente" },
  "21": { name: "Tilburg", group: "Gemeente" },
  "22": { name: "Wijk bij Duurstede", group: "Gemeente" },
  "23": { name: "Dijk en Waard", group: "Gemeente" },
  "30": { name: "Aa en Maas", group: "Waterschap" },
};

function regionsOf(code: string): string[] {
  if (code === "GR20221123") return ["23"];
  if (code.startsWith("WS")) return ["30"];
  return ["10", "11", "20", "21", "22"];
}

function detailPayload(code: string, regionId?: string) {
  const regions = regionsOf(code);
  const groups = [...new Set(regions.map((id) => REGIONS[id].group))].map((group, i) => ({
    Id: i + 2,
    Name: group,
    Options: [{ Id: 1, Value: "-" }, ...regions.filter((id) => REGIONS[id].group === group).map((id) => ({ Id: Number(id), Value: REGIONS[id].name }))],
  }));
  return {
    Info: { Code: code, Name: NAMES[code.slice(0, 2)], Date: code.slice(2) },
    Stemregio: {
      StemregioId: regionId ? Number(regionId) : 1,
      Naam: regionId ? REGIONS[regionId].name : "Nederland",
      OpkomstPercentage: regionId ? "70,1%" : "78,3%",
      Partij: [{ Naam: "PVV", AantalStemmen: regionId ? "1.000" : "1.520.000", AantalZetels: regionId ? null : "22", Percentage: regionId ? "12,5%" : "14,38%" }],
    },
    Regios: { Regios: groups },
  };
}

function kiesraad(url: URL): Response | undefined {
  if (url.hostname !== "www.verkiezingsuitslagen.nl") return undefined;
  const path = url.pathname;
  if (path === "/verkiezingen" || path === "/Verkiezingen/index/1") return htmlResponse(overview(PAGE_1));
  if (path === "/Verkiezingen/index/2") return htmlResponse(overview(PAGE_2));
  if (path.startsWith("/Verkiezingen/index/")) return htmlResponse("");
  const detail = /^\/verkiezingen\/detailJson\/([A-Z]{2}\d{8})(?:\/(\d+))?$/.exec(path);
  if (detail) return jsonResponse(detailPayload(detail[1], detail[2]));
  return undefined;
}

/* ------------------------------------------------------------------ */
/*  What an election question asks                                     */
/* ------------------------------------------------------------------ */

describe("extractVerkiezingAsk", () => {
  it("reads the kind, year, area and level", () => {
    expect(extractVerkiezingAsk("Wat was de verkiezingsuitslag in Tilburg bij de Tweede Kamerverkiezingen?")).toMatchObject({ verkiezing: "TK", gebied: "Tilburg", landelijk: false });
    expect(extractVerkiezingAsk("Opkomst in Wijk bij Duurstede bij de gemeenteraadsverkiezingen")).toMatchObject({ verkiezing: "GR", gebied: "Wijk bij Duurstede" });
    expect(extractVerkiezingAsk("Uitslag Provinciale Statenverkiezingen 2023 in Noord-Brabant")).toMatchObject({ verkiezing: "PS", jaar: 2023, gebied: "Noord-Brabant" });
    expect(extractVerkiezingAsk("Statenverkiezingen 2019 in de provincie Utrecht")).toMatchObject({ verkiezing: "PS", jaar: 2019, gebied: "Utrecht", niveau: "provincie" });
    expect(extractVerkiezingAsk("Uitslag van de Europese verkiezingen in de gemeente Groningen")).toMatchObject({ verkiezing: "EP", gebied: "Groningen", niveau: "gemeente" });
    expect(extractVerkiezingAsk("Landelijke uitslag van de Tweede Kamerverkiezingen 2023")).toMatchObject({ verkiezing: "TK", jaar: 2023, gebied: undefined, landelijk: true });
  });

  it("knows the kinds by their compounds", () => {
    expect(extractVerkiezingHint("statenverkiezingen in gelderland")).toBe("PS");
    expect(extractVerkiezingHint("kamerverkiezingen 2021")).toBe("TK");
    expect(extractVerkiezingHint("raadsverkiezingen amsterdam")).toBe("GR");
    expect(extractVerkiezingHint("europese parlementsverkiezingen 2024")).toBe("EP");
  });
});

/* ------------------------------------------------------------------ */
/*  The source: level, kind and year                                   */
/* ------------------------------------------------------------------ */

describe("VerkiezingsuitslagenSource: the level and the election a request asks", () => {
  beforeEach(() => mockFetch(kiesraad));

  it("matches a place that runs on, on its longest known start", async () => {
    const source = new VerkiezingsuitslagenSource(testConfig);
    const out = await source.uitslag({ verkiezing: "TK", gebied: "Tilburg bij de Tweede Kamerverkiezingen" });
    expect(out.uitslag).toMatchObject({ gebied: "Tilburg", niveau: "gemeente", verkiezingCode: "TK20251029" });
    // A name with "bij" in it stays whole.
    const wijk = await source.uitslag({ verkiezing: "TK", gebied: "Wijk bij Duurstede" });
    expect(wijk.uitslag?.gebied).toBe("Wijk bij Duurstede");
  });

  it("decides a name that is both a province and a municipality by the level, else by the election", async () => {
    const source = new VerkiezingsuitslagenSource(testConfig);
    expect((await source.uitslag({ verkiezing: "TK", gebied: "Utrecht" })).uitslag?.niveau).toBe("gemeente");
    expect((await source.uitslag({ verkiezing: "PS", gebied: "Utrecht" })).uitslag?.niveau).toBe("provincie");
    expect((await source.uitslag({ verkiezing: "PS", gebied: "Utrecht", niveau: "gemeente" })).uitslag?.niveau).toBe("gemeente");
    expect((await source.uitslag({ verkiezing: "TK", gebied: "Utrecht", niveau: "provincie" })).uitslag?.niveau).toBe("provincie");
  });

  it("finds a region named in the question when no area was read from it", async () => {
    const source = new VerkiezingsuitslagenSource(testConfig);
    const out = await source.uitslag({ verkiezing: "GR", jaar: 2022, vraag: "Gemeenteraadsverkiezingen 2022 Utrecht uitslag" });
    // GR20221123 (a herindelingsverkiezing) has no Utrecht: the March election of that year.
    expect(out.uitslag).toMatchObject({ gebied: "Utrecht", niveau: "gemeente", verkiezingCode: "GR20220316" });
    expect(requests.some((u) => u.pathname === "/Verkiezingen/index/2")).toBe(true);
    // No region in the question: the national result.
    const land = await source.uitslag({ verkiezing: "TK", vraag: "Hoeveel zetels kreeg de PVV bij de Tweede Kamerverkiezingen?" });
    expect(land.uitslag).toMatchObject({ niveau: "land", gebied: "Nederland" });
  });

  it("takes the election of the year asked, from the further overview pages", async () => {
    const source = new VerkiezingsuitslagenSource(testConfig);
    const out = await source.uitslag({ verkiezing: "PS", jaar: 2019, gebied: "Noord-Brabant" });
    expect(out.uitslag).toMatchObject({ verkiezingCode: "PS20190320", gebied: "Noord-Brabant", niveau: "provincie" });
    // The national result of a Gemeenteraad year: the general (March) election, not the herindeling.
    const gr = await source.uitslag({ verkiezing: "GR", jaar: 2022 });
    expect(gr.uitslag?.verkiezingCode).toBe("GR20220316");
  });

  it("says so when there is no election of that kind in that year", async () => {
    const source = new VerkiezingsuitslagenSource(testConfig);
    const out = await source.uitslag({ verkiezing: "TK", jaar: 2024 });
    expect(out.uitslag?.verkiezingCode).toBe("TK20251029");
    expect(out.access_note).toContain("Geen Tweede Kamer-verkiezing in 2024");
  });

  it("gives the national result for an area the election does not have, and says so", async () => {
    const source = new VerkiezingsuitslagenSource(testConfig);
    const out = await source.uitslag({ verkiezing: "WS", gebied: "Tilburg" });
    expect(out.uitslag?.niveau).toBe("land");
    expect(out.gebiedNietGevonden).toBe("Tilburg");
    expect(out.access_note).toContain("Waterschap");
    expect(out.access_note).toContain("LANDELIJKE uitslag");
  });

  it("puts the national result next to a regional one when asked", async () => {
    const source = new VerkiezingsuitslagenSource(testConfig);
    const out = await source.uitslag({ verkiezing: "TK", gebied: "Tilburg", metLandelijk: true });
    expect(out.uitslag?.gebied).toBe("Tilburg");
    expect(out.landelijk).toMatchObject({ niveau: "land", gebied: "Nederland" });
  });
});

describe("nl_gov_ask: election results at the level of the question", () => {
  beforeEach(() => mockFetch(kiesraad));

  it("answers the Tilburg question with Tilburg's result, not the national one", async () => {
    const out = await ask({ question: "Wat was de verkiezingsuitslag in Tilburg bij de Tweede Kamerverkiezingen?" });
    expect(out.summary).toContain("Tilburg (gemeente)");
    expect(out.records[0].data).toMatchObject({ gebied: "Tilburg", niveau: "gemeente", verkiezing: "TK20251029" });
  });

  it("answers a Statenverkiezing in a province with the province, a question without an area nationally", async () => {
    const ps = await ask({ question: "Uitslag Provinciale Statenverkiezingen 2023 in Noord-Brabant" });
    expect(ps.records[0].data).toMatchObject({ gebied: "Noord-Brabant", niveau: "provincie", verkiezing: "PS20230315" });
    const tk = await ask({ question: "Hoeveel zetels kreeg de PVV bij de Tweede Kamerverkiezingen 2025?" });
    expect(tk.records[0].data).toMatchObject({ gebied: "Nederland", niveau: "land", aantal_zetels: 22 });
  });

  it("says in the summary that an area was not found, and compares with the country when asked", async () => {
    const ws = await ask({ question: "Uitslag waterschapsverkiezingen in Tilburg" });
    expect(ws.summary).toContain("LANDELIJK");
    expect(ws.summary).toContain("'Tilburg' niet gevonden");
    const cmp = await ask({ question: "Vergelijk de uitslag in Tilburg bij de Tweede Kamerverkiezingen met de landelijke uitslag" });
    expect(cmp.records[0].data).toMatchObject({ gebied: "Tilburg", percentage: 12.5, landelijk_percentage: 14.38 });
  });

  it("plans the kind, year, area and level", async () => {
    const plan = await ask({ question: "Statenverkiezingen 2019 in de provincie Utrecht", dryRun: true });
    expect(plan.estimated_sources).toEqual(["verkiezingsuitslagen"]);
    expect(plan.planned_requests[0].params).toMatchObject({ verkiezing: "PS", jaar: 2019, gebied: "Utrecht", niveau: "provincie" });
  });
});

/* ------------------------------------------------------------------ */
/*  DNB statistics                                                     */
/* ------------------------------------------------------------------ */

describe("detectDnbIntent", () => {
  it("picks the dataset, and a filter where the topic names one series", () => {
    expect(detectDnbIntent("wat is de huidige wisselkoers van de euro tegen de dollar volgens dnb?")).toMatchObject({ slug: "exchange-rates-of-the-euro-and-gold-price-day", filter: "us dollar" });
    expect(detectDnbIntent("hoeveel spaargeld hebben nederlandse huishoudens?")).toMatchObject({ slug: "dutch-household-savings-month", filter: "total savings" });
    expect(detectDnbIntent("hoe hoog is de dekkingsgraad van pensioenfondsen?")).toMatchObject({ slug: "individual-pension-fund-data-ftk-quarter", filter: "policy funding ratio" });
    expect(detectDnbIntent("rente op spaarrekeningen volgens dnb")).toMatchObject({ slug: "mfi-household-deposits-and-loans-interest-rates-month", filter: "deposits redeemable at notice - total" });
    expect(detectDnbIntent("wat is de gemiddelde hypotheekrente?")).toMatchObject({ filter: "loans for house purchasing - total" });
    expect(detectDnbIntent("betalingsbalans van nederland")?.slug).toBe("balance-of-payments-quarter");
    expect(detectDnbIntent("hoeveel betaalfraude was er?")?.slug).toBe("fraudulent-payment-statistics-half-year");
    expect(detectDnbIntent("dnb statistieken hypotheken 2025")?.slug).toBe("residential-mortgage-loans-provided-to-households-by-sector");
    // DNB named with words its catalogue knows.
    expect(detectDnbIntent("dnb cijfers over beleggingsfondsen")).toBeDefined();
  });

  it("lists related datasets for the answer without a key", () => {
    const intent = detectDnbIntent("wisselkoers van de yen")!;
    expect(intent.alternatives.length).toBeGreaterThan(0);
    expect(intent.alternatives).not.toContain(intent.slug);
    expect(intent.alternatives.every((slug) => slug.startsWith("exchange-rates"))).toBe(true);
  });

  it("is no DNB question for a bare 'rente' or 'pensioen', the law, taxes or a broad word without a figure", () => {
    for (const q of [
      "wanneer gaat de aow-leeftijd omhoog?",
      "wat is de rente?",
      "hoe werkt mijn pensioen?",
      "wat verandert de nieuwe pensioenwet voor pensioenfondsen?",
      "hoe werkt de hypotheekrenteaftrek?",
      "hoeveel belasting betaal ik over mijn spaargeld?",
      "hoeveel rente betaal ik over mijn studieschuld?",
      "mag ik mijn hypotheek oversluiten?",
      "wat doet dnb?",
      "welke zorgverzekeraars zijn er?",
    ]) {
      expect(detectDnbIntent(q), q).toBeUndefined();
    }
  });
});

const DNB_RECORDS = {
  records: [
    { period: "2026-10-30T00:00:00+00:00", value: 1.1172, continent: "America", currency: "US dollar", typeOfRate: "spot rates" },
    { period: "2026-10-30T00:00:00+00:00", value: 175.68, continent: "Asia", currency: "Japanese yen", typeOfRate: "spot rates" },
    { period: "2026-10-29T00:00:00+00:00", value: 1.1158, continent: "America", currency: "US dollar", typeOfRate: "spot rates" },
  ],
  _metadata: { page: 1, pageSize: 2000, hasMorePages: false, totalCount: 3, lastReleaseDate: "2026-10-30T16:00:00" },
};

describe("nl_gov_ask: DNB statistics", () => {
  it("without DNB_API_KEY answers with the catalogue's datasets and says the key is needed, without a request", async () => {
    mockFetch(() => undefined);
    const out = await ask({ question: "Hoeveel spaargeld hebben Nederlandse huishoudens?" });
    expect(requests).toEqual([]);
    expect(out.summary).toContain("DNB_API_KEY");
    expect(out.records[0].data.slug).toBe("dutch-household-savings-month");
    expect(out.access_note).toContain("DNB_API_KEY ontbreekt");
  });

  it("with DNB_API_KEY reads the newest records of the dataset, filtered on the series asked", async () => {
    vi.stubEnv("DNB_API_KEY", "test-key");
    mockFetch((url) => (url.hostname === "api.dnb.nl" ? jsonResponse(DNB_RECORDS) : undefined));
    const out = await ask({ question: "Wat is de huidige wisselkoers van de euro tegen de dollar volgens DNB?" });
    expect(requests[0].pathname).toMatch(/\/exchange-rates-of-the-euro-and-gold-price-day$/);
    expect(requests[0].searchParams.get("sortDirection")).toBe("desc");
    expect(out.summary).toContain("nieuwste periode 2026-10-30");
    expect(out.records.map((r: any) => r.data.dimensions.currency)).toEqual(["US dollar", "US dollar"]);
  });

  it("plans the dataset with the key, and no request without it", async () => {
    const without = await ask({ question: "Hoe hoog is de dekkingsgraad van pensioenfondsen?", dryRun: true });
    expect(without).toMatchObject({ estimated_sources: ["dnb"], planned_requests: [] });
    vi.stubEnv("DNB_API_KEY", "test-key");
    const withKey = await ask({ question: "Hoe hoog is de dekkingsgraad van pensioenfondsen?", dryRun: true });
    expect(withKey.planned_requests[0]).toMatchObject({ connector: "dnb", params: { dataset: "individual-pension-fund-data-ftk-quarter", query: "policy funding ratio" } });
  });

  it("leaves parliament and the AOW to their own routes", async () => {
    for (const question of ["Kamervragen over de dekkingsgraad van pensioenfondsen", "Wanneer gaat de AOW-leeftijd omhoog?"]) {
      const plan = await ask({ question, dryRun: true });
      expect(plan.estimated_sources, question).not.toContain("dnb");
    }
  });
});
