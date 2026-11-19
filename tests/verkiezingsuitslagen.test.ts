import { X509Certificate } from "node:crypto";
import tls from "node:tls";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  SECTIGO_DV_R36_INTERMEDIATE_PEM,
  VerkiezingsuitslagenSource,
  parseDutchNumber,
  parseVerkiezingenOverview,
} from "../src/sources/verkiezingsuitslagen.js";
import { clearHttpCache } from "../src/utils/connector-runtime.js";
import { htmlResponse, jsonResponse, testConfig } from "./helpers/config.js";

/*
 * The databank's requests carry extraCa: once fetch refuses the site's incomplete
 * chain they go over node:https with the missing intermediate (see fetchWithTimeout
 * in src/utils/http.ts), and keep going that way. node:https.request is replaced
 * here by one that answers from `kiesraad.route`, as the fetch stub does, and
 * records the CA list of the agent each request went out with.
 */
const kiesraad = vi.hoisted(() => ({
  route: (_url: string): Response => new Response("not found", { status: 404 }),
  calls: [] as Array<{ url: string; ca: string[] }>,
}));

vi.mock("node:https", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:https")>();
  const { EventEmitter } = await import("node:events");
  const { Readable } = await import("node:stream");
  const request = (
    url: string,
    options: { agent?: { options?: { ca?: string[] } } },
    onResponse: (res: unknown) => void,
  ) => {
    const req = Object.assign(new EventEmitter(), {
      end: () => {
        kiesraad.calls.push({ url: String(url), ca: options.agent?.options?.ca ?? [] });
        void (async () => {
          const response = kiesraad.route(String(url));
          const body = Buffer.from(await response.arrayBuffer());
          const headers: Record<string, string> = {};
          response.headers.forEach((value, name) => {
            headers[name] = value;
          });
          const res = Object.assign(Readable.from([body], { objectMode: false }), {
            statusCode: response.status,
            headers,
            rawHeaders: Object.entries(headers).flat(),
          });
          onResponse(res);
        })().catch((error) => req.emit("error", error));
      },
    });
    return req;
  };
  return { ...actual, default: { ...actual, request }, request };
});

const overviewHtml = `
<div class="row">
<a href="/verkiezingen/detail/GR20260318">
  <span class="uitslag col-md-6 GR">
    <span class="verkiezingsnaam">Gemeenteraad</span>
    <span class="datum">18 maart 2026</span>
    <span class="opkomst">Opkomst: <span class="value">53,75%</span></span>
  </span>
</a>
<a href="/verkiezingen/detail/TK20251029">
  <span class="uitslag col-md-6 TK">
    <span class="verkiezingsnaam">Tweede Kamer</span>
    <span class="datum">29 oktober 2025</span>
    <span class="opkomst">Opkomst: <span class="value">78,3%</span></span>
  </span>
</a>
</div>`;

const nationalPayload = {
  Info: { Code: "TK20251029", Name: "Tweede Kamer", Date: "29 oktober 2025" },
  Stemregio: {
    StemregioId: 745610,
    Naam: "Nederland",
    Kiesgerechtigden: "13.589.128",
    Opkomst: "10.640.324",
    OpkomstPercentage: "78,3%",
    AantalGeldigeStemmen: "10.571.990",
    AantalBlancoStemmen: "40.128",
    AantalOngeldigeStemmen: "28.206",
    Partij: [
      { Naam: "D66", AantalStemmen: "1.790.634", AantalZetels: "26", Percentage: "16,94%", PartijUri: "d66" },
      { Naam: "PVV", AantalStemmen: "1.520.000", AantalZetels: "22", Percentage: "14,38%", PartijUri: "pvv" },
    ],
  },
  Regios: {
    Regios: [
      {
        Id: 2,
        Name: "Provincie",
        Options: [
          { Id: 745610, Value: "-" },
          { Id: 745612, Value: "Fryslân" },
        ],
      },
      {
        Id: 3,
        Name: "Gemeente",
        Options: [
          { Id: 745610, Value: "-" },
          { Id: 745792, Value: "Aalsmeer" },
        ],
      },
    ],
  },
};

const gemeentePayload = {
  Info: { Code: "TK20251029", Name: "Tweede Kamer", Date: "29 oktober 2025" },
  Stemregio: {
    StemregioId: 745792,
    Naam: "Aalsmeer",
    Kiesgerechtigden: "23.684",
    Opkomst: "19.689",
    OpkomstPercentage: "83,13%",
    AantalGeldigeStemmen: "19.589",
    Partij: [
      { Naam: "VVD", AantalStemmen: "4.496", AantalZetels: null, Percentage: "22,95%", PartijUri: "vvd" },
    ],
  },
};

function stubKiesraad() {
  const routeMock = vi.fn((url: string) => {
    if (url.endsWith("/verkiezingen")) return htmlResponse(overviewHtml);
    if (url.includes("/detailJson/TK20251029/745792")) return jsonResponse(gemeentePayload);
    if (url.includes("/detailJson/TK20251029/745612")) {
      return jsonResponse({ ...gemeentePayload, Stemregio: { ...gemeentePayload.Stemregio, StemregioId: 745612, Naam: "Fryslân" } });
    }
    if (url.includes("/detailJson/")) return jsonResponse(nationalPayload);
    return new Response("not found", { status: 404 });
  });
  kiesraad.route = routeMock;
  kiesraad.calls = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string) => routeMock(url)));
  return routeMock;
}

/** fetch as Node's refuses verkiezingsuitslagen.nl: the leaf's issuer is missing from the chain. */
function incompleteChainFetch() {
  const fetchMock = vi.fn(async () => {
    const cause = Object.assign(new Error("unable to verify the first certificate"), { code: "UNABLE_TO_VERIFY_LEAF_SIGNATURE" });
    throw new TypeError("fetch failed", { cause });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("the Sectigo DV R36 intermediate that verkiezingsuitslagen.nl leaves out", () => {
  const intermediate = new X509Certificate(SECTIGO_DV_R36_INTERMEDIATE_PEM);

  it("is the documented certificate", () => {
    expect(intermediate.fingerprint256).toBe(
      "8C:54:C3:34:B6:6B:A4:E4:26:77:2A:F4:A3:F9:13:6C:19:A1:AE:C7:29:FD:B2:8C:53:5C:07:A5:A4:EF:22:E0",
    );
    expect(intermediate.subject).toContain("CN=Sectigo Public Server Authentication CA DV R36");
    expect(intermediate.ca).toBe(true);
    expect(new Date(intermediate.validTo).toISOString()).toBe("2036-03-21T23:59:59.000Z");
  });

  it("is signed by a root in Node's own CA list (Sectigo Public Server Authentication Root R46)", () => {
    const issuers = tls.rootCertificates
      .map((pem) => new X509Certificate(pem))
      .filter((root) => intermediate.checkIssued(root) && intermediate.verify(root.publicKey));
    expect(issuers.map((root) => root.subject)).toEqual([
      expect.stringContaining("CN=Sectigo Public Server Authentication Root R46"),
    ]);
  });
});

describe("parseDutchNumber", () => {
  it("parses Dutch thousands and decimal separators", () => {
    expect(parseDutchNumber("1.790.634")).toBe(1790634);
    expect(parseDutchNumber("16,94%")).toBe(16.94);
    expect(parseDutchNumber("78,3%")).toBe(78.3);
    expect(parseDutchNumber(42)).toBe(42);
  });

  it("returns null for missing or non-numeric values", () => {
    expect(parseDutchNumber(null)).toBeNull();
    expect(parseDutchNumber("")).toBeNull();
    expect(parseDutchNumber("n.v.t.")).toBeNull();
  });
});

describe("parseVerkiezingenOverview", () => {
  it("extracts code, name, date and turnout newest-first", () => {
    const items = parseVerkiezingenOverview(overviewHtml);
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      code: "GR20260318",
      soort: "Gemeenteraad",
      naam: "Gemeenteraad",
      datum: "18 maart 2026",
      opkomst: "53,75%",
    });
    expect(items[1].code).toBe("TK20251029");
  });
});

describe("VerkiezingsuitslagenSource", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    clearHttpCache();
  });

  it("returns the national result for an explicit code without listing elections", async () => {
    const routeMock = stubKiesraad();
    const source = new VerkiezingsuitslagenSource(testConfig);
    const out = await source.uitslag({ verkiezing: "TK20251029" });

    expect(routeMock).toHaveBeenCalledTimes(1);
    expect(out.uitslag).toMatchObject({
      gebied: "Nederland",
      niveau: "land",
      kiesgerechtigden: 13589128,
      opkomstPercentage: 78.3,
      geldigeStemmen: 10571990,
    });
    expect(out.uitslag!.partijen[0]).toMatchObject({
      partij: "D66",
      aantalStemmen: 1790634,
      percentage: 16.94,
      aantalZetels: 26,
    });
  });

  it("drills down to a municipality by name", async () => {
    stubKiesraad();
    const source = new VerkiezingsuitslagenSource(testConfig);
    const out = await source.uitslag({ verkiezing: "TK20251029", gebied: "aalsmeer" });

    expect(out.uitslag).toMatchObject({ gebied: "Aalsmeer", niveau: "gemeente", opkomstPercentage: 83.13 });
    expect(out.params.stemregioId).toBe("745792");
  });

  it("once fetch refuses the incomplete chain, sends every request with Node's CA list plus the missing intermediate", async () => {
    stubKiesraad();
    const fetchMock = incompleteChainFetch();
    const out = await new VerkiezingsuitslagenSource(testConfig).uitslag({ verkiezing: "tweede kamer", gebied: "aalsmeer" });

    expect(out.uitslag).toMatchObject({ gebied: "Aalsmeer", niveau: "gemeente" });
    // fetch is tried once at most; from then on the origin goes over https at once.
    expect(fetchMock.mock.calls.length).toBeLessThanOrEqual(1);
    expect(kiesraad.calls.map((c) => new URL(c.url).pathname)).toEqual([
      "/verkiezingen",
      "/verkiezingen/detailJson/TK20251029",
      "/verkiezingen/detailJson/TK20251029/745792",
    ]);
    for (const call of kiesraad.calls) {
      expect(call.ca).toContain(SECTIGO_DV_R36_INTERMEDIATE_PEM);
      expect(tls.rootCertificates.every((pem) => call.ca.includes(pem))).toBe(true);
    }
  });

  it("matches a province name with diacritics", async () => {
    stubKiesraad();
    const source = new VerkiezingsuitslagenSource(testConfig);
    const out = await source.uitslag({ verkiezing: "TK20251029", gebied: "fryslan" });

    expect(out.uitslag?.niveau).toBe("provincie");
    expect(out.params.stemregioId).toBe("745612");
  });

  it("falls back to the national result and explains an unknown area", async () => {
    stubKiesraad();
    const source = new VerkiezingsuitslagenSource(testConfig);
    const out = await source.uitslag({ verkiezing: "TK20251029", gebied: "Atlantis" });

    expect(out.uitslag?.niveau).toBe("land");
    expect(out.access_note).toContain("niet gevonden");
  });

  it("resolves an election kind to the most recent matching election", async () => {
    stubKiesraad();
    const source = new VerkiezingsuitslagenSource(testConfig);
    const out = await source.uitslag({ verkiezing: "tweede kamer" });

    expect(out.params.verkiezing).toBe("TK20251029");
  });

  it("defaults to the most recent election when none is given", async () => {
    stubKiesraad();
    const source = new VerkiezingsuitslagenSource(testConfig);
    const out = await source.uitslag({});

    expect(out.params.verkiezing).toBe("GR20260318");
    expect(out.access_note).toContain("meest recente");
  });

  it("lists available elections with a hint when the name is unknown", async () => {
    stubKiesraad();
    const source = new VerkiezingsuitslagenSource(testConfig);
    const out = await source.uitslag({ verkiezing: "Landdag" });

    expect(out.uitslag).toBeUndefined();
    expect(out.verkiezingen).toHaveLength(2);
    expect(out.access_note).toContain("niet gevonden");
  });
});
