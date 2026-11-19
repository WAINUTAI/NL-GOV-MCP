import { beforeEach, describe, expect, it, vi } from "vitest";
import { KnmiSource, explainKnmiError, resetKnmiKeyLimitState } from "../src/sources/knmi.js";
import { clearHttpCache, getConnectorHealth } from "../src/utils/connector-runtime.js";
import { SourceRequestError } from "../src/utils/http.js";
import { mapSourceError } from "../src/utils/response.js";
import { testConfig } from "./helpers/config.js";

/*
 * A 429 from KNMI is the limit of the API key (mostly the shared anonymous one), not
 * an outage; the circuit that a run of them opens says so too. The circuit itself
 * behaves as before: this file opens the "knmi" circuit, so it stays in a file of its own.
 */

function rateLimited() {
  const fetchMock = vi.fn(async () =>
    new Response(JSON.stringify({ error: "Rate Limit Exceeded" }), {
      status: 429,
      headers: { "content-type": "application/json", "retry-after": "0" },
    }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

async function caught(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(() => undefined, (e: unknown) => e);
}

describe("KNMI: a rate limit explained as the limit of the API key", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    clearHttpCache();
    resetKnmiKeyLimitState();
  });

  it("a 429 says the key's limit is reached, that the anonymous key is shared, and how to get one's own", async () => {
    rateLimited();
    const error = await caught(new KnmiSource(testConfig, "anonieme-sleutel").latestObservations(5));
    expect(error).toMatchObject({ code: "rate_limited", status: 429 });

    const mapped = mapSourceError(error, "KNMI");
    expect(mapped.error).toBe("rate_limited");
    expect(mapped.message).toMatch(/^KNMI rate limit reached: /);
    expect(mapped.message).toContain("limiet voor deze API-sleutel (KNMI_API_KEY) is bereikt");
    expect(mapped.message).toContain("anonieme sleutel");
    expect(mapped.message).toContain("gedeeld");
    expect(mapped.suggestion).toContain("developer.dataplatform.knmi.nl");
    expect(mapped.suggestion).toContain("'registered' key");
  });

  it("the circuit that 429s open is explained the same way, and still opens as before", async () => {
    const fetchMock = rateLimited();
    const source = new KnmiSource(testConfig, "anonieme-sleutel");
    // Three 429s in a row open the circuit (the test above already gave one).
    while (!getConnectorHealth("knmi").circuit_open) {
      expect(await caught(source.latestObservations(5))).toMatchObject({ code: "rate_limited" });
      expect(getConnectorHealth("knmi").consecutive_failures).toBeLessThanOrEqual(3);
    }
    const callsBefore = fetchMock.mock.calls.length;

    // Another KNMI tool now meets the open circuit, without a request.
    const error = await caught(source.warnings(5));
    expect(error).toMatchObject({ code: "circuit_open", status: 503 });
    expect(fetchMock.mock.calls.length).toBe(callsBefore);
    expect(getConnectorHealth("knmi").circuit_open).toBe(true);

    const mapped = mapSourceError(error, "KNMI");
    expect(mapped.error).toBe("circuit_open");
    expect(mapped.retry_after).toBeGreaterThan(0);
    expect(mapped.message).toMatch(/^KNMI is temporarily unavailable \(circuit open\): /);
    expect(mapped.message).toContain("HTTP 429");
    expect(mapped.message).toContain("limiet voor deze API-sleutel (KNMI_API_KEY) is bereikt");
    expect(mapped.message).toContain("anonieme sleutel");
    expect(mapped.suggestion).toContain("'registered' key");
  });

  it("an open circuit without a 429 since the last success does not claim the key's limit", () => {
    const circuit = new SourceRequestError({ message: "Circuit open for connector 'knmi'", endpoint: "https://api.dataplatform.knmi.nl/x", code: "circuit_open", status: 503, retryAfter: 300 });
    const mapped = mapSourceError(explainKnmiError(circuit), "KNMI");
    expect(mapped.error).toBe("circuit_open");
    expect(mapped.retry_after).toBe(300);
    expect(mapped.message).toContain("na herhaalde fouten");
    expect(mapped.message).toContain("Was dat HTTP 429");
    expect(mapped.message).not.toContain("na herhaalde HTTP 429-antwoorden");
  });

  it("leaves other failures as they were", () => {
    const notFound = new SourceRequestError({ message: "Source request failed with status 404", endpoint: "https://api.dataplatform.knmi.nl/x", code: "http_error", status: 404 });
    expect(explainKnmiError(notFound)).toBe(notFound);
    const queueFull = new SourceRequestError({ message: "queue full", endpoint: "https://api.dataplatform.knmi.nl/x", code: "rate_limited", status: 503, retryAfter: 1 });
    expect(explainKnmiError(queueFull)).toBe(queueFull);
    expect(mapSourceError(queueFull, "KNMI").message).toBe("KNMI rate limit reached");
  });
});
