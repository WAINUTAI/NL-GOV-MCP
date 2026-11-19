import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../src/server.js";
import { DNB_CATALOG, DNB_CATALOG_VERSION } from "../src/sources/dnb-catalog.js";
import { DnbStatisticsSource, searchDnbCatalog, suggestDnbSlugs } from "../src/sources/dnb-statistics.js";
import { clearHttpCache } from "../src/utils/connector-runtime.js";
import { InvalidInputError } from "../src/utils/response.js";
import { jsonResponse, testConfig } from "./helpers/config.js";

/** A statisticsdata page as DNB returns it. */
function dnbPage(records: Array<Record<string, unknown>>, meta: Record<string, unknown> = {}) {
  return {
    records,
    _metadata: {
      page: 1,
      pageSize: records.length,
      hasMorePages: false,
      totalCount: records.length,
      lastReleaseDate: "2026-11-06T00:00:00+01:00",
      isDeprecated: false,
      expectedRemovalDate: null,
      ...meta,
    },
  };
}

const FX_RECORDS = [
  { period: "2026-10-31T00:00:00+00:00", value: 1.0811, continent: "America", currency: "US dollar", typeOfRate: "Spot rate" },
  { period: "2026-10-31T00:00:00+00:00", value: 0.8467, continent: "Europe", currency: "Pound sterling", typeOfRate: "Spot rate" },
  { period: "2026-10-30T00:00:00+00:00", value: 1.0797, continent: "America", currency: "US dollar", typeOfRate: "Spot rate" },
];

interface Payload {
  error?: string;
  message?: string;
  suggestion?: string;
  details?: { suggestions?: string[] };
  summary?: string;
  access_note?: string;
  records?: Array<{ title: string; canonical_url: string; data: Record<string, unknown> }>;
  provenance?: { total_results?: number; endpoint?: string };
}

async function callDnb(args: Record<string, unknown>): Promise<Payload> {
  const server = createServer();
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "dnb-catalog-test", version: "1.0.0" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  try {
    const result = (await client.callTool({ name: "dnb_statistics_search", arguments: args })) as { content: Array<{ text: string }> };
    return JSON.parse(result.content[0].text) as Payload;
  } finally {
    await client.close();
    await server.close();
  }
}

beforeEach(() => {
  vi.restoreAllMocks();
  clearHttpCache();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("DNB catalogue (generated from the OpenAPI definition)", () => {
  it("holds the 88 datasets of v2026061000, the five of 6 Nov 2026 included, with short descriptions", () => {
    expect(DNB_CATALOG_VERSION).toBe("v2026061000");
    expect(DNB_CATALOG).toHaveLength(88);
    const slugs = new Set(DNB_CATALOG.map((e) => e.slug));
    expect(slugs.size).toBe(88);
    for (const slug of [
      "top-25-largest-categories-of-domestic-spending-quarter",
      "top-25-largest-categories-of-spending-abroad-quarter",
      "mfi-household-deposits-and-loans-volumes-month",
      "mfi-non-financial-corporations-deposits-and-loans-interest-rates-month",
      "mfi-non-financial-corporations-deposits-and-loans-volumes-month",
    ]) {
      expect(slugs.has(slug), slug).toBe(true);
    }
    for (const e of DNB_CATALOG) {
      expect(e.description.length, e.slug).toBeLessThanOrEqual(200);
      expect(e.description, e.slug).not.toMatch(/<[a-z]/i);
      expect(e.dimensions, e.slug).not.toContain("period");
      expect(e.dimensions, e.slug).not.toContain("value");
    }
    expect(DNB_CATALOG.filter((e) => e.deprecated).map((e) => e.slug).sort()).toEqual([
      "macroeconomic-scoreboard-quarter",
      "macroeconomic-scoreboard-year",
    ]);
  });

  it("finds datasets for Dutch and English topic words", () => {
    expect(searchDnbCatalog("hypotheek")[0].slug).toBe("residential-mortgage-loans-provided-to-households-by-sector");
    expect(searchDnbCatalog("pension").slice(0, 3).every((e) => e.slug.includes("pension"))).toBe(true);
    expect(searchDnbCatalog("pensioenfondsen dekkingsgraad")[0].slug).toBe("individual-pension-fund-data-ftk-quarter");
    expect(searchDnbCatalog("wisselkoers")[0].slug).toMatch(/^exchange-rates-of-the-euro/);
    expect(searchDnbCatalog("fraude")[0].slug).toBe("fraudulent-payment-statistics-half-year");
    expect(searchDnbCatalog("xyzzy")).toEqual([]);
    expect(searchDnbCatalog("")).toHaveLength(88);
  });

  it("puts deprecated datasets after current ones", () => {
    const all = searchDnbCatalog(undefined);
    expect(all.slice(-2).every((e) => e.deprecated)).toBe(true);
  });

  it("suggests the closest slugs for an unknown one", () => {
    expect(suggestDnbSlugs("exchange-rates-day")[0]).toBe("exchange-rates-of-the-euro-and-gold-price-day");
    expect(suggestDnbSlugs("top-25-domestic-spending")[0]).toBe("top-25-largest-categories-of-domestic-spending-quarter");
    expect(suggestDnbSlugs("interest-rates").slice(0, 2).every((s) => s.includes("interest-rates"))).toBe(true);
  });
});

describe("DnbStatisticsSource: slugs and the statisticsdata endpoint", () => {
  it("hangs a bare catalogue slug under statisticsdata/<catalogue version>, newest first", async () => {
    const fetchMock = vi.fn(async () => jsonResponse(dnbPage(FX_RECORDS)));
    vi.stubGlobal("fetch", fetchMock);

    const out = await new DnbStatisticsSource(testConfig, "test-key").search({ dataset: "exchange-rates-of-the-euro-and-gold-price-day", rows: 2 });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const u = new URL(url);
    expect(`${u.origin}${u.pathname}`).toBe("https://api.dnb.nl/statisticsdata/v2026061000/exchange-rates-of-the-euro-and-gold-price-day");
    expect(Object.fromEntries(u.searchParams)).toEqual({ pageSize: "2000", sort: "period", sortDirection: "desc", page: "1" });
    expect((init.headers as Record<string, string>)["Ocp-Apim-Subscription-Key"]).toBe("test-key");

    expect(out.items).toHaveLength(2);
    expect(out.items[0]).toMatchObject({
      period: "2026-10-31",
      value: 1.0811,
      unit: "Per euro",
      label: "America | US dollar | Spot rate",
      dimensions: { continent: "America", currency: "US dollar", typeOfRate: "Spot rate" },
      dataset: "exchange-rates-of-the-euro-and-gold-price-day",
    });
    expect(out.total).toBe(3);
    expect(out.lastReleaseDate).toBe("2026-11-06");
    expect(out.isDeprecated).toBeUndefined();
    expect(out.access_note).toContain("Laatste publicatie door DNB: 2026-11-06");
    expect(out.access_note).toContain("CC-BY 4.0");
  });

  it.each([
    "top-25-largest-categories-of-domestic-spending-quarter",
    "TOP-25-LARGEST-CATEGORIES-OF-DOMESTIC-SPENDING-QUARTER",
    "/top-25-largest-categories-of-domestic-spending-quarter",
    "statisticsdata/top-25-largest-categories-of-domestic-spending-quarter",
    "statisticsdata/v2026061000/top-25-largest-categories-of-domestic-spending-quarter",
    "https://api.dnb.nl/statisticsdata/v2026061000/top-25-largest-categories-of-domestic-spending-quarter",
    "https://api.dnb.nl/top-25-largest-categories-of-domestic-spending-quarter",
  ])("resolves %s to the catalogue endpoint", async (dataset) => {
    const fetchMock = vi.fn(async () => jsonResponse(dnbPage([])));
    vi.stubGlobal("fetch", fetchMock);
    await new DnbStatisticsSource(testConfig, "test-key").search({ dataset, rows: 3 });
    const u = new URL((fetchMock.mock.calls[0] as unknown as [string])[0]);
    expect(u.pathname).toBe("/statisticsdata/v2026061000/top-25-largest-categories-of-domestic-spending-quarter");
  });

  it.each([
    "interest-rates",
    "statisticsdata/v2026061000/interest-rates",
    "https://api.dnb.nl/statisticsdata/v2026061000/exchange-rates-day",
  ])("refuses the unknown slug %s with suggestions and no request", async (dataset) => {
    const fetchMock = vi.fn(async () => jsonResponse(dnbPage([])));
    vi.stubGlobal("fetch", fetchMock);
    const err = await new DnbStatisticsSource(testConfig, "test-key").search({ dataset, rows: 3 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(InvalidInputError);
    expect((err as InvalidInputError).message).toContain("Onbekende DNB-dataset");
    expect((err as InvalidInputError).suggestion).toMatch(/Bedoelde je: [a-z0-9-]+/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("passes a path under another version on unchanged (DNB may roll out a newer one)", async () => {
    const fetchMock = vi.fn(async () => jsonResponse(dnbPage(FX_RECORDS)));
    vi.stubGlobal("fetch", fetchMock);
    const out = await new DnbStatisticsSource(testConfig, "test-key").search({ dataset: "statisticsdata/v2027010100/exchange-rates-of-the-euro-and-gold-price-day", rows: 5 });
    const u = new URL((fetchMock.mock.calls[0] as unknown as [string])[0]);
    expect(u.pathname).toBe("/statisticsdata/v2027010100/exchange-rates-of-the-euro-and-gold-price-day");
    expect(u.searchParams.get("sortDirection")).toBe("desc");
    expect(out.items[0].unit).toBe("Per euro");
  });

  it("reports a deprecated dataset and its removal date from _metadata", async () => {
    vi.stubGlobal("fetch", vi.fn(async () =>
      jsonResponse(dnbPage([{ period: "2025-01-01T00:00:00+00:00", value: 47.7, typeOfIndex: "Net international investment position as % of GDP" }], {
        isDeprecated: true,
        expectedRemovalDate: "2027-01-27T00:00:00",
      })),
    ));
    const out = await new DnbStatisticsSource(testConfig, "test-key").search({ dataset: "macroeconomic-scoreboard-year", rows: 5 });
    expect(out.isDeprecated).toBe(true);
    expect(out.expectedRemovalDate).toBe("2027-01-27");
    expect(out.access_note).toMatch(/deprecated; de data verdwijnt op 2027-01-27/);
    expect(out.items[0]).toMatchObject({ period: "2025-01-01", value: 47.7, label: "Net international investment position as % of GDP" });
  });

  it("reads the value from marketValue where the catalogue says so", async () => {
    vi.stubGlobal("fetch", vi.fn(async () =>
      jsonResponse(dnbPage([{ period: "2026-06-30T00:00:00+00:00", marketValue: 1234.5, instrumentType: "Listed shares", sectorHolder: "Households" }])),
    ));
    const out = await new DnbStatisticsSource(testConfig, "test-key").search({ dataset: "dutch-securities-holdings-by-sector-of-the-holder-by-type-of-security", rows: 5 });
    expect(out.items[0]).toMatchObject({ value: 1234.5, dimensions: { instrumentType: "Listed shares", sectorHolder: "Households" } });
  });

  it("filters periods client-side and reads further pages, newest first, until the period starts", async () => {
    const pages: Record<string, ReturnType<typeof dnbPage>> = {
      "1": dnbPage([{ period: "2026-09-30T00:00:00+00:00", value: 3, sector: "A" }, { period: "2026-06-30T00:00:00+00:00", value: 2, sector: "A" }], { hasMorePages: true, totalCount: 6 }),
      "2": dnbPage([{ period: "2025-12-31T00:00:00+00:00", value: 1, sector: "A" }, { period: "2025-09-30T00:00:00+00:00", value: 0, sector: "A" }], { hasMorePages: true, totalCount: 6 }),
      "3": dnbPage([{ period: "2024-12-31T00:00:00+00:00", value: -1, sector: "A" }, { period: "2024-09-30T00:00:00+00:00", value: -2, sector: "A" }], { hasMorePages: false, totalCount: 6 }),
    };
    const fetchMock = vi.fn(async (input: unknown) => jsonResponse(pages[new URL(String(input)).searchParams.get("page") ?? "1"]));
    vi.stubGlobal("fetch", fetchMock);

    const out = await new DnbStatisticsSource(testConfig, "test-key").search({
      dataset: "balance-of-payments-quarter",
      startPeriod: "2025Q3",
      endPeriod: "2025",
      rows: 10,
    });
    expect(out.items.map((x) => x.period)).toEqual(["2025-12-31", "2025-09-30"]);
    expect(out.total).toBe(2);
    // Page 2 reached 2025-09, still inside the period, so page 3 was read and its 2024 records ended the scan.
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(out.access_note).toContain("client-side over 6 van 6 records (3 pagina's)");
  });

  it("stops once enough rows match", async () => {
    const fetchMock = vi.fn(async () => jsonResponse(dnbPage(FX_RECORDS, { hasMorePages: true, totalCount: 9000 })));
    vi.stubGlobal("fetch", fetchMock);
    const out = await new DnbStatisticsSource(testConfig, "test-key").search({ dataset: "exchange-rates-of-the-euro-and-gold-price-day", rows: 2 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(out.total).toBe(9000);
  });

  it.each(["2024/03", "maart 2024", "2024-3"])("refuses the period %s", async (startPeriod) => {
    const fetchMock = vi.fn(async () => jsonResponse(dnbPage([])));
    vi.stubGlobal("fetch", fetchMock);
    await expect(
      new DnbStatisticsSource(testConfig, "test-key").search({ dataset: "balance-of-payments-quarter", startPeriod, rows: 3 }),
    ).rejects.toThrow(/Ongeldige startPeriod/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("dnb_statistics_search tool", () => {
  it("searches the catalogue without dataset and without a key, no request", async () => {
    vi.stubEnv("DNB_API_KEY", "");
    const fetchMock = vi.fn(async () => jsonResponse({}));
    vi.stubGlobal("fetch", fetchMock);

    const payload = await callDnb({ query: "hypotheek", rows: 5 });
    expect(payload.error).toBeUndefined();
    expect(payload.records?.[0].data.slug).toBe("residential-mortgage-loans-provided-to-households-by-sector");
    expect(payload.records?.[0].data.dataset).toBe("statisticsdata/v2026061000/residential-mortgage-loans-provided-to-households-by-sector");
    expect(payload.records?.[0].canonical_url).toBe("https://api.dnb.nl/statisticsdata/v2026061000/residential-mortgage-loans-provided-to-households-by-sector");
    expect(payload.summary).toContain("DNB-datasets voor 'hypotheek'");
    expect(payload.access_note).toContain("'dataset' = data.slug");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("lists the catalogue when neither dataset nor query is given", async () => {
    const payload = await callDnb({ rows: 200 });
    expect(payload.records).toHaveLength(88);
    expect(payload.provenance?.total_results).toBe(88);
  });

  it("says when nothing in the catalogue matches", async () => {
    const payload = await callDnb({ query: "xyzzy" });
    expect(payload.records).toHaveLength(0);
    expect(payload.access_note).toContain("Geen dataset gevonden");
  });

  it("answers an unknown slug with invalid_input and the closest slugs", async () => {
    vi.stubEnv("DNB_API_KEY", "test-key");
    const fetchMock = vi.fn(async () => jsonResponse(dnbPage([])));
    vi.stubGlobal("fetch", fetchMock);

    const payload = await callDnb({ dataset: "exchange-rates-day" });
    expect(payload.error).toBe("invalid_input");
    expect(payload.suggestion).toContain("exchange-rates-of-the-euro-and-gold-price-day");
    expect(payload.details?.suggestions?.[0]).toBe("exchange-rates-of-the-euro-and-gold-price-day");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("gives data with dimensions, the release date and the deprecation in the records", async () => {
    vi.stubEnv("DNB_API_KEY", "test-key");
    vi.stubGlobal("fetch", vi.fn(async () =>
      jsonResponse(dnbPage([{ period: "2025-01-01T00:00:00+00:00", value: 6.5, typeOfIndex: "Private sector credit flow as % of GDP" }], {
        isDeprecated: true,
        expectedRemovalDate: "2027-01-27T00:00:00",
      })),
    ));
    const payload = await callDnb({ dataset: "macroeconomic-scoreboard-year", rows: 3 });
    expect(payload.error).toBeUndefined();
    expect(payload.summary).toBe("1 DNB datapunten (macroeconomic-scoreboard-year), dataset deprecated");
    expect(payload.records?.[0].data).toMatchObject({
      period: "2025-01-01",
      value: 6.5,
      dimensions: { typeOfIndex: "Private sector credit flow as % of GDP" },
      last_release_date: "2026-11-06",
      deprecated: true,
      expected_removal_date: "2027-01-27",
    });
    expect(payload.access_note).toContain("2027-01-27");
  });

  it("still asks for the key when a dataset is given without one", async () => {
    vi.stubEnv("DNB_API_KEY", "");
    const payload = await callDnb({ dataset: "macroeconomic-scoreboard-year" });
    expect(payload.error).toBe("not_configured");
  });
});
