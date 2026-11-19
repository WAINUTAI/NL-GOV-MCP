import { createServer, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { clearHttpCache } from "../src/utils/connector-runtime.js";
import { getJson, getText, SourceRequestError } from "../src/utils/http.js";

/*
 * A test PKI made for this file only (EC P-256, valid until 2126): root -> intermediate
 * -> leaf for localhost and 127.0.0.1. The local server sends only its leaf, as
 * verkiezingsuitslagen.nl does, so a client needs the intermediate from elsewhere.
 * The key belongs to this throwaway leaf and protects nothing.
 */
const TEST_ROOT_PEM = `-----BEGIN CERTIFICATE-----
MIIBhDCCASqgAwIBAgIUV1PuwHDRl9gbOW/cGFeRLeNN6JowCgYIKoZIzj0EAwIw
HzEdMBsGA1UEAwwUbmwtZ292LW1jcCB0ZXN0IHJvb3QwIBcNMjYxMTE5MDk1MzI2
WhgPMjEyNjEwMjYwOTUzMjZaMB8xHTAbBgNVBAMMFG5sLWdvdi1tY3AgdGVzdCBy
b290MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEIHZjggyGYCi/zmGsjnHBId0B
yZjGM1nPUdZdRnJrHHV5Vc2dB+iY2nMzd9WclSA3Gz1XFcaLBwoZuuTMv4QiPqNC
MEAwDwYDVR0TAQH/BAUwAwEB/zAOBgNVHQ8BAf8EBAMCAQYwHQYDVR0OBBYEFIlM
BCJIKCZSqzY5lSkA8l/SFVYYMAoGCCqGSM49BAMCA0gAMEUCIQC65qSj4hJfe0r6
MUfcPcKQ5YvpPKPkp0M0jeu6//ZBvgIge3i2hBEGaMIygeU+7r8lVLm05fNE+OEI
Av9RkNm3eQM=
-----END CERTIFICATE-----
`;

const TEST_INTERMEDIATE_PEM = `-----BEGIN CERTIFICATE-----
MIIBrzCCAVagAwIBAgIUA18+Xp153unk3zK2gTmfjPDKGJgwCgYIKoZIzj0EAwIw
HzEdMBsGA1UEAwwUbmwtZ292LW1jcCB0ZXN0IHJvb3QwIBcNMjYxMTE5MDk1MzI2
WhgPMjEyNjEwMjYwOTUzMjZaMCcxJTAjBgNVBAMMHG5sLWdvdi1tY3AgdGVzdCBp
bnRlcm1lZGlhdGUwWTATBgcqhkjOPQIBBggqhkjOPQMBBwNCAAQgO4RjOHlvNnjj
uSYjwMg4yGx6yfYGjTTGYRqfDIZlaZ7lTlKP0UIqvS8cvYVs03kf1HvxTjT7ftQj
BdPb7ujjo2YwZDASBgNVHRMBAf8ECDAGAQH/AgEAMA4GA1UdDwEB/wQEAwIBBjAd
BgNVHQ4EFgQU81Qe5i/W6NxQ0Xa891Bvh2cL3ZEwHwYDVR0jBBgwFoAUiUwEIkgo
JlKrNjmVKQDyX9IVVhgwCgYIKoZIzj0EAwIDRwAwRAIgF3LUvyYV2f9KhRMyzx4L
BBkk4FYLwTvg/cxTdIwS7DcCIH1lTw0Uc+/Gua3r30kP+nVVRGKWJ9PI24QgdH/f
MDjq
-----END CERTIFICATE-----
`;

const TEST_LEAF_PEM = `-----BEGIN CERTIFICATE-----
MIIB0jCCAXigAwIBAgIUSgOe5LwUe0glgiaAtdhmS66t9lkwCgYIKoZIzj0EAwIw
JzElMCMGA1UEAwwcbmwtZ292LW1jcCB0ZXN0IGludGVybWVkaWF0ZTAgFw0yNjEx
MTkwOTUzMjZaGA8yMTI2MTAyNjA5NTMyNlowFDESMBAGA1UEAwwJbG9jYWxob3N0
MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAESDsvwEFkPLZBoALXV0r/yBp2GxYb
CGIYTXVVLPdW8kHRkj04qDBSmY4IF8DBfsC03OaU2ehxrE5bFAIsSpdLqqOBkjCB
jzAMBgNVHRMBAf8EAjAAMA4GA1UdDwEB/wQEAwIHgDATBgNVHSUEDDAKBggrBgEF
BQcDATAaBgNVHREEEzARgglsb2NhbGhvc3SHBH8AAAEwHQYDVR0OBBYEFKOebMn8
PdbXRe0zWn6emz8LV5QrMB8GA1UdIwQYMBaAFPNUHuYv1ujcUNF2vPdQb4dnC92R
MAoGCCqGSM49BAMCA0gAMEUCIQDq9mtqp3xG+14yA4WyeFdH9rg60bjzQSit6DoR
9L5TzwIgRutnA1tnRaEtKNC/1j3/rwQUMFnhtzOC5afL16ocT/Y=
-----END CERTIFICATE-----
`;

const TEST_LEAF_KEY = `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgH7JYr4n43CfvNhYs
FRxM95xEJ0/lnL4ep2je3SmThKChRANCAARIOy/AQWQ8tkGgAtdXSv/IGnYbFhsI
YhhNdVUs91byQdGSPTioMFKZjggXwMF+wLTc5pTZ6HGsTlsUAixKl0uq
-----END PRIVATE KEY-----
`;

/** The test CA as Node's own list would hold it: the root only, no intermediate. */
const ROOT_ONLY = [TEST_ROOT_PEM];
/** Root plus the missing intermediate: what extraCa adds for verkiezingsuitslagen.nl. */
const ROOT_AND_INTERMEDIATE = [TEST_ROOT_PEM, TEST_INTERMEDIATE_PEM];

let main: Server;
let other: Server;
let mainOrigin = "";
let otherOrigin = "";
const seen: Array<{ server: string; path: string; ua?: string; acceptEncoding?: string }> = [];

function listen(server: Server): Promise<string> {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve(`https://127.0.0.1:${(server.address() as AddressInfo).port}`));
  });
}

function leafOnlyServer(name: string): Server {
  return createServer({ key: TEST_LEAF_KEY, cert: TEST_LEAF_PEM }, (req, res) => {
    seen.push({ server: name, path: req.url ?? "", ua: req.headers["user-agent"], acceptEncoding: req.headers["accept-encoding"] });
    if (req.url === "/json") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, server: name }));
    } else if (req.url === "/gzip") {
      res.writeHead(200, { "content-type": "text/plain", "content-encoding": "gzip" });
      res.end(gzipSync("uitgepakt"));
    } else if (req.url === "/same-origin-redirect") {
      res.writeHead(302, { location: "/json" });
      res.end();
    } else if (req.url === "/cross-origin-redirect") {
      res.writeHead(302, { location: `${otherOrigin}/json` });
      res.end();
    } else if (req.url === "/missing") {
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("niet gevonden");
    } else {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end(`hallo van ${name}`);
    }
  });
}

beforeAll(async () => {
  main = leafOnlyServer("main");
  other = leafOnlyServer("other");
  mainOrigin = await listen(main);
  otherOrigin = await listen(other);
});

afterAll(async () => {
  main.closeAllConnections();
  other.closeAllConnections();
  await Promise.all([new Promise((r) => main.close(r)), new Promise((r) => other.close(r))]);
});

let n = 0;
/** A fresh connector per request: no cache, no shared circuit, no retry. */
function opts(extraCa?: string[]) {
  n += 1;
  return { connector: `extra-ca-test-${n}`, retries: 0, disableCache: true, ...(extraCa ? { extraCa } : {}) };
}

async function failure(promise: Promise<unknown>): Promise<SourceRequestError> {
  const error = await promise.then(() => undefined, (e: unknown) => e);
  expect(error).toBeInstanceOf(SourceRequestError);
  return error as SourceRequestError;
}

describe("RequestOptions.extraCa: a missing intermediate, with verification intact", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
    clearHttpCache();
    seen.length = 0;
  });

  it("uses fetch as it is while fetch succeeds: a complete chain costs nothing extra", async () => {
    const fetchMock = vi.fn(async () => new Response("via fetch", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const { data } = await getText(`${otherOrigin}/`, opts(ROOT_AND_INTERMEDIATE));
    expect(data).toBe("via fetch");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(seen).toHaveLength(0);
  });

  it("does not retry other failures with the extra certificates", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => {
      throw new TypeError("fetch failed", { cause: Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }) });
    }));
    const error = await failure(getText(`${otherOrigin}/`, opts(ROOT_AND_INTERMEDIATE)));
    expect(error.code).toBe("network_error");
    // A retry over https would have reached the running server.
    expect(seen).toHaveLength(0);
  });

  it("control: without extraCa the leaf-only server is refused", async () => {
    const error = await failure(getText(`${mainOrigin}/`, opts()));
    expect(error.code).toBe("network_error");
    expect(seen).toHaveLength(0);
  });

  it("a trusted root alone does not complete the chain: the incomplete chain is still refused", async () => {
    const error = await failure(getText(`${mainOrigin}/`, opts(ROOT_ONLY)));
    expect(error.code).toBe("network_error");
    expect(error.message).toMatch(/verify the first certificate|LEAF_SIGNATURE|issuer/i);
    expect(seen).toHaveLength(0);
  });

  it("the intermediate alone is no trust anchor: without a trusted root the request is refused", async () => {
    const error = await failure(getText(`${mainOrigin}/`, opts([TEST_INTERMEDIATE_PEM])));
    expect(error.code).toBe("network_error");
    expect(seen).toHaveLength(0);
  });

  it("root plus the missing intermediate verifies, and the response reads as any other", async () => {
    const { data, meta } = await getJson<{ ok: boolean; server: string }>(`${mainOrigin}/json`, opts(ROOT_AND_INTERMEDIATE));
    expect(data).toEqual({ ok: true, server: "main" });
    expect(meta.status).toBe(200);
    expect(seen[0]).toMatchObject({ server: "main", path: "/json", ua: "nl-gov-mcp/0.1.0" });
  });

  it("after the first refusal, sends that origin's extraCa requests over https at once", async () => {
    await getText(`${mainOrigin}/`, opts(ROOT_AND_INTERMEDIATE));
    const realFetch = globalThis.fetch;
    const fetchSpy = vi.fn((input: string | URL | Request, init?: RequestInit) => realFetch(input, init));
    vi.stubGlobal("fetch", fetchSpy);

    const { data } = await getText(`${mainOrigin}/`, opts(ROOT_AND_INTERMEDIATE));
    expect(data).toBe("hallo van main");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("decompresses a gzip body, as fetch does", async () => {
    const { data } = await getText(`${mainOrigin}/gzip`, opts(ROOT_AND_INTERMEDIATE));
    expect(data).toBe("uitgepakt");
    expect(seen[0].acceptEncoding).toContain("gzip");
  });

  it("reports a 404 as an http_error with its status", async () => {
    const error = await failure(getText(`${mainOrigin}/missing`, opts(ROOT_AND_INTERMEDIATE)));
    expect(error).toMatchObject({ code: "http_error", status: 404 });
  });

  it("follows a redirect within the origin with the extra certificates", async () => {
    const { data, meta } = await getJson<{ server: string }>(`${mainOrigin}/same-origin-redirect`, opts(ROOT_AND_INTERMEDIATE));
    expect(data.server).toBe("main");
    expect(meta.finalUrl).toBe(`${mainOrigin}/json`);
  });

  it("leaves the extra certificates behind on a redirect to another origin", async () => {
    // The other server has the same leaf-only chain: reachable with extraCa, refused once the redirect leaves it.
    const error = await failure(getText(`${mainOrigin}/cross-origin-redirect`, opts(ROOT_AND_INTERMEDIATE)));
    expect(error.code).toBe("network_error");
    expect(seen.map((s) => s.server)).toEqual(["main"]);
  });
});
