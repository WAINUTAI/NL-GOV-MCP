import type { AppConfig } from "../types.js";
import { getJson, getText } from "../utils/http.js";
import { placeKey, placeKeys } from "../utils/place-aliases.js";

/**
 * Kiesraad — Databank Verkiezingsuitslagen.
 *
 * Elections were a blind spot: this server could tell you what parliament
 * decided, what a municipality spends and how its neighbourhoods score on
 * crime, but not how it voted. The Kiesraad databank serves per-party results
 * per election, drillable to province and municipality.
 *
 * Keyless JSON endpoints behind the databank UI:
 *   /verkiezingen/detailJson/{code}                  -> national result + region index
 *   /verkiezingen/detailJson/{code}/{stemregioId}    -> result for one region
 * The election overview page carries the list of published elections; there is
 * no JSON list endpoint, so it is parsed from the (server-rendered) HTML.
 */
const BASE = "https://www.verkiezingsuitslagen.nl";
const OVERVIEW_URL = `${BASE}/verkiezingen`;
const CONNECTOR = "verkiezingsuitslagen";

/**
 * The intermediate certificate that verkiezingsuitslagen.nl leaves out of its TLS
 * chain. The server sends only its leaf (CN=verkiezingsuitslagen.nl), so Node fails
 * with UNABLE_TO_VERIFY_LEAF_SIGNATURE: unlike browsers and curl on Windows, Node does
 * not fetch a missing intermediate itself. Supplied as RequestOptions.extraCa for this
 * source's requests only; verification stays complete (the chain must still end in a
 * root of Node's own CA list, hostname and validity are checked). When the site sends
 * the full chain, or moves to another CA, nothing changes: Node's roots stay trusted.
 *
 *   Subject:  C=GB, O=Sectigo Limited, CN=Sectigo Public Server Authentication CA DV R36
 *   Issuer:   C=GB, O=Sectigo Limited, CN=Sectigo Public Server Authentication Root R46
 *             (in tls.rootCertificates of Node 22 and 24)
 *   Serial:   397A66CC2756362E0DAA87CA6EABE3B1
 *   Valid:    2021-03-22 00:00:00 UTC to 2036-03-21 23:59:59 UTC
 *   SHA-256:  8C:54:C3:34:B6:6B:A4:E4:26:77:2A:F4:A3:F9:13:6C:19:A1:AE:C7:29:FD:B2:8C:53:5C:07:A5:A4:EF:22:E0
 *   SHA-1:    DD:55:B4:52:02:91:E2:76:58:8F:0D:D0:2F:AF:D8:3A:73:68:E0:FA
 *   Source:   http://crt.sectigo.com/SectigoPublicServerAuthenticationCADVR36.crt (the leaf's AIA)
 *
 * Checked on 2026-11-19: signed by the R46 root in Node's tls.rootCertificates, and the
 * served leaf (valid to 2027-05-21) verifies with it. tests/verkiezingsuitslagen.test.ts
 * checks the fingerprint and the root signature.
 */
export const SECTIGO_DV_R36_INTERMEDIATE_PEM = `-----BEGIN CERTIFICATE-----
MIIGTDCCBDSgAwIBAgIQOXpmzCdWNi4NqofKbqvjsTANBgkqhkiG9w0BAQwFADBf
MQswCQYDVQQGEwJHQjEYMBYGA1UEChMPU2VjdGlnbyBMaW1pdGVkMTYwNAYDVQQD
Ey1TZWN0aWdvIFB1YmxpYyBTZXJ2ZXIgQXV0aGVudGljYXRpb24gUm9vdCBSNDYw
HhcNMjEwMzIyMDAwMDAwWhcNMzYwMzIxMjM1OTU5WjBgMQswCQYDVQQGEwJHQjEY
MBYGA1UEChMPU2VjdGlnbyBMaW1pdGVkMTcwNQYDVQQDEy5TZWN0aWdvIFB1Ymxp
YyBTZXJ2ZXIgQXV0aGVudGljYXRpb24gQ0EgRFYgUjM2MIIBojANBgkqhkiG9w0B
AQEFAAOCAY8AMIIBigKCAYEAljZf2HIz7+SPUPQCQObZYcrxLTHYdf1ZtMRe7Yeq
RPSwygz16qJ9cAWtWNTcuICc++p8Dct7zNGxCpqmEtqifO7NvuB5dEVexXn9RFFH
12Hm+NtPRQgXIFjx6MSJcNWuVO3XGE57L1mHlcQYj+g4hny90aFh2SCZCDEVkAja
EMMfYPKuCjHuuF+bzHFb/9gV8P9+ekcHENF2nR1efGWSKwnfG5RawlkaQDpRtZTm
M64TIsv/r7cyFO4nSjs1jLdXYdz5q3a4L0NoabZfbdxVb+CUEHfB0bpulZQtH1Rv
38e/lIdP7OTTIlZh6OYL6NhxP8So0/sht/4J9mqIGxRFc0/pC8suja+wcIUna0HB
pXKfXTKpzgis+zmXDL06ASJf5E4A2/m+Hp6b84sfPAwQ766rI65mh50S0Di9E3Pn
2WcaJc+PILsBmYpgtmgWTR9eV9otfKRUBfzHUHcVgarub/XluEpRlTtZudU5xbFN
xx/DgMrXLUAPaI60fZ6wA+PTAgMBAAGjggGBMIIBfTAfBgNVHSMEGDAWgBRWc1hk
lfmSGrASKgRieaFAFYghSTAdBgNVHQ4EFgQUaMASFhgOr872h6YyV6NGUV3LBycw
DgYDVR0PAQH/BAQDAgGGMBIGA1UdEwEB/wQIMAYBAf8CAQAwHQYDVR0lBBYwFAYI
KwYBBQUHAwEGCCsGAQUFBwMCMBsGA1UdIAQUMBIwBgYEVR0gADAIBgZngQwBAgEw
VAYDVR0fBE0wSzBJoEegRYZDaHR0cDovL2NybC5zZWN0aWdvLmNvbS9TZWN0aWdv
UHVibGljU2VydmVyQXV0aGVudGljYXRpb25Sb290UjQ2LmNybDCBhAYIKwYBBQUH
AQEEeDB2ME8GCCsGAQUFBzAChkNodHRwOi8vY3J0LnNlY3RpZ28uY29tL1NlY3Rp
Z29QdWJsaWNTZXJ2ZXJBdXRoZW50aWNhdGlvblJvb3RSNDYucDdjMCMGCCsGAQUF
BzABhhdodHRwOi8vb2NzcC5zZWN0aWdvLmNvbTANBgkqhkiG9w0BAQwFAAOCAgEA
YtOC9Fy+TqECFw40IospI92kLGgoSZGPOSQXMBqmsGWZUQ7rux7cj1du6d9rD6C8
ze1B2eQjkrGkIL/OF1s7vSmgYVafsRoZd/IHUrkoQvX8FZwUsmPu7amgBfaY3g+d
q1x0jNGKb6I6Bzdl6LgMD9qxp+3i7GQOnd9J8LFSietY6Z4jUBzVoOoz8iAU84OF
h2HhAuiPw1ai0VnY38RTI+8kepGWVfGxfBWzwH9uIjeooIeaosVFvE8cmYUB4TSH
5dUyD0jHct2+8ceKEtIoFU/FfHq/mDaVnvcDCZXtIgitdMFQdMZaVehmObyhRdDD
4NQCs0gaI9AAgFj4L9QtkARzhQLNyRf87Kln+YU0lgCGr9HLg3rGO8q+Y4ppLsOd
unQZ6ZxPNGIfOApbPVf5hCe58EZwiWdHIMn9lPP6+F404y8NNugbQixBber+x536
WrZhFZLjEkhp7fFXf9r32rNPfb74X/U90Bdy4lzp3+X1ukh1BuMxA/EEhDoTOS3l
7ABvc7BYSQubQ2490OcdkIzUh3ZwDrakMVrbaTxUM2p24N6dB+ns2zptWCva6jzW
r8IWKIMxzxLPv5Kt3ePKcUdvkBU/smqujSczTzzSjIoR5QqQA6lN1ZRSnuHIWCvh
JEltkYnTAH41QJ6SAWO66GrrUESwN/cgZzL4JLEqz1Y=
-----END CERTIFICATE-----
`;

/** Request options shared by every call to the databank. */
const REQUEST = {
  connector: CONNECTOR,
  timeoutMs: 20_000,
  extraCa: [SECTIGO_DV_R36_INTERMEDIATE_PEM],
} as const;

/** Election kind prefixes used in Kiesraad codes (e.g. TK20251029). */
export const VERKIEZING_SOORTEN: Record<string, string> = {
  TK: "Tweede Kamer",
  EK: "Eerste Kamer",
  EP: "Europees Parlement",
  GR: "Gemeenteraad",
  PS: "Provinciale Staten",
  WS: "Waterschap",
  ER: "Eilandsraad",
  KC: "Kiescollege",
  RF: "Referendum",
};

const CODE_PATTERN = /^[A-Z]{2}\d{8}$/;

export interface VerkiezingSummary {
  code: string;
  soort: string;
  naam: string;
  datum: string;
  opkomst: string;
  url: string;
}

export interface PartijUitslag {
  partij: string;
  aantalStemmen: number | null;
  percentage: number | null;
  aantalZetels: number | null;
  partijUri: string;
}

export interface GebiedUitslag {
  verkiezingCode: string;
  verkiezingNaam: string;
  verkiezingDatum: string;
  gebied: string;
  gebiedId: string;
  niveau: "land" | "provincie" | "gemeente";
  kiesgerechtigden: number | null;
  opkomst: number | null;
  opkomstPercentage: number | null;
  geldigeStemmen: number | null;
  blancoStemmen: number | null;
  ongeldigeStemmen: number | null;
  partijen: PartijUitslag[];
  url: string;
}

interface RegioOption {
  Id?: unknown;
  Value?: unknown;
}

interface RegioGroup {
  Id?: unknown;
  Name?: unknown;
  Options?: RegioOption[];
}

interface StemregioPayload {
  StemregioId?: unknown;
  Naam?: unknown;
  Kiesgerechtigden?: unknown;
  Opkomst?: unknown;
  OpkomstPercentage?: unknown;
  AantalGeldigeStemmen?: unknown;
  AantalBlancoStemmen?: unknown;
  AantalOngeldigeStemmen?: unknown;
  Partij?: Array<{
    Naam?: unknown;
    AantalStemmen?: unknown;
    AantalZetels?: unknown;
    Percentage?: unknown;
    PartijUri?: unknown;
  }>;
}

interface DetailPayload {
  Info?: {
    Code?: unknown;
    Name?: unknown;
    Date?: unknown;
    HeeftGemeentes?: unknown;
  };
  Stemregio?: StemregioPayload;
  Regios?: { Regios?: RegioGroup[] };
}

function str(value: unknown): string {
  if (value === null || value === undefined) return "";
  return String(value);
}

/**
 * Kiesraad renders numbers Dutch-style: "1.790.634" and "16,94%". Turn them into
 * real numbers so downstream tooling can sort and aggregate.
 */
export function parseDutchNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  const raw = str(value).trim();
  if (!raw) return null;
  const cleaned = raw.replace(/%/g, "").replace(/\./g, "").replace(/,/g, ".").trim();
  if (!/^-?\d+(\.\d+)?$/.test(cleaned)) return null;
  const parsed = Number(cleaned);
  return Number.isFinite(parsed) ? parsed : null;
}

/** Fold accents and case so "Fryslân" matches "fryslan". */
function normalizeName(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function soortFromCode(code: string): string {
  return VERKIEZING_SOORTEN[code.slice(0, 2).toUpperCase()] ?? code.slice(0, 2).toUpperCase();
}

/** Parse the server-rendered election overview into structured summaries. */
export function parseVerkiezingenOverview(html: string): VerkiezingSummary[] {
  const results: VerkiezingSummary[] = [];
  const blockPattern =
    /<a href="\/verkiezingen\/detail\/([A-Z]{2}\d{8})">([\s\S]*?)<\/a>/g;

  for (const match of html.matchAll(blockPattern)) {
    const code = match[1];
    const block = match[2];
    const naam = /<span class="verkiezingsnaam">([\s\S]*?)<\/span>/.exec(block)?.[1]?.trim() ?? "";
    const datum = /<span class="datum">([\s\S]*?)<\/span>/.exec(block)?.[1]?.trim() ?? "";
    const opkomst =
      /<span class="opkomst">[\s\S]*?<span class="value">([\s\S]*?)<\/span>/.exec(block)?.[1]?.trim() ??
      "";

    if (results.some((r) => r.code === code)) continue;
    results.push({
      code,
      soort: soortFromCode(code),
      naam: naam || soortFromCode(code),
      datum,
      opkomst,
      url: `${BASE}/verkiezingen/detail/${code}`,
    });
  }

  return results;
}

/** ISO date embedded in a Kiesraad code: TK20251029 -> 2025-10-29. */
function dateFromCode(code: string): string {
  const digits = code.slice(2);
  return `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}`;
}

export class VerkiezingsuitslagenSource {
  constructor(private readonly config: AppConfig) {}

  async listVerkiezingen(): Promise<{ items: VerkiezingSummary[]; endpoint: string }> {
    const { data, meta } = await getText(OVERVIEW_URL, REQUEST);
    return { items: parseVerkiezingenOverview(data), endpoint: meta.url };
  }

  /**
   * Resolve what the caller typed into an election code: an exact code, an
   * election kind ("TK", "gemeenteraad"), or nothing at all (most recent).
   */
  private async resolveCode(
    verkiezing: string | undefined,
  ): Promise<{ code?: string; candidates: VerkiezingSummary[]; note?: string }> {
    const raw = (verkiezing ?? "").trim();
    if (CODE_PATTERN.test(raw.toUpperCase())) {
      return { code: raw.toUpperCase(), candidates: [] };
    }

    const { items } = await this.listVerkiezingen();
    if (!items.length) {
      return { candidates: [], note: "Kon de verkiezingenlijst niet lezen van verkiezingsuitslagen.nl." };
    }

    // Overview is published newest-first; keep that order as the recency order.
    if (!raw) {
      return {
        code: items[0].code,
        candidates: items,
        note: `Geen verkiezing opgegeven; meest recente gebruikt (${items[0].naam}, ${items[0].datum}).`,
      };
    }

    const needle = normalizeName(raw);
    const prefix = raw.toUpperCase().slice(0, 2);
    const match =
      items.find((item) => normalizeName(item.naam) === needle) ??
      items.find((item) => normalizeName(item.naam).includes(needle)) ??
      (VERKIEZING_SOORTEN[prefix] ? items.find((item) => item.code.startsWith(prefix)) : undefined);

    if (!match) {
      return {
        candidates: items,
        note: `Verkiezing '${raw}' niet gevonden. Beschikbaar: ${items
          .map((item) => `${item.code} (${item.naam})`)
          .join(", ")}.`,
      };
    }

    return { code: match.code, candidates: items };
  }

  private mapStemregio(
    payload: DetailPayload,
    args: { code: string; niveau: GebiedUitslag["niveau"] },
  ): GebiedUitslag {
    const stemregio = payload.Stemregio ?? {};
    const gebiedId = str(stemregio.StemregioId);
    const partijen: PartijUitslag[] = (stemregio.Partij ?? []).map((party) => ({
      partij: str(party.Naam),
      aantalStemmen: parseDutchNumber(party.AantalStemmen),
      percentage: parseDutchNumber(party.Percentage),
      aantalZetels: parseDutchNumber(party.AantalZetels),
      partijUri: str(party.PartijUri),
    }));

    return {
      verkiezingCode: args.code,
      verkiezingNaam: str(payload.Info?.Name) || soortFromCode(args.code),
      verkiezingDatum: str(payload.Info?.Date) || dateFromCode(args.code),
      gebied: str(stemregio.Naam),
      gebiedId,
      niveau: args.niveau,
      kiesgerechtigden: parseDutchNumber(stemregio.Kiesgerechtigden),
      opkomst: parseDutchNumber(stemregio.Opkomst),
      opkomstPercentage: parseDutchNumber(stemregio.OpkomstPercentage),
      geldigeStemmen: parseDutchNumber(stemregio.AantalGeldigeStemmen),
      blancoStemmen: parseDutchNumber(stemregio.AantalBlancoStemmen),
      ongeldigeStemmen: parseDutchNumber(stemregio.AantalOngeldigeStemmen),
      partijen,
      url: `${BASE}/verkiezingen/detail/${args.code}`,
    };
  }

  async uitslag(args: { verkiezing?: string; gebied?: string }): Promise<{
    uitslag?: GebiedUitslag;
    verkiezingen: VerkiezingSummary[];
    endpoint: string;
    params: Record<string, string>;
    access_note?: string;
  }> {
    const resolved = await this.resolveCode(args.verkiezing);
    if (!resolved.code) {
      return {
        verkiezingen: resolved.candidates,
        endpoint: OVERVIEW_URL,
        params: { verkiezing: args.verkiezing ?? "" },
        access_note: resolved.note,
      };
    }

    const code = resolved.code;
    const nationalUrl = `${BASE}/verkiezingen/detailJson/${encodeURIComponent(code)}`;
    const { data: national, meta } = await getJson<DetailPayload>(nationalUrl, REQUEST);

    const notes = [resolved.note].filter(Boolean) as string[];
    const gebied = (args.gebied ?? "").trim();

    if (!gebied) {
      return {
        uitslag: this.mapStemregio(national, { code, niveau: "land" }),
        verkiezingen: resolved.candidates,
        endpoint: meta.url,
        params: { verkiezing: code },
        access_note: notes.join(" ") || undefined,
      };
    }

    const groups = national.Regios?.Regios ?? [];
    // The databank lists the official names, so "Den Haag" has to reach
    // "'s-Gravenhage" and "Friesland" has to reach "Fryslân".
    const needles = placeKeys(gebied);
    let matchId: string | undefined;
    let matchName = "";
    let niveau: GebiedUitslag["niveau"] = "gemeente";

    for (const group of groups) {
      const groupName = normalizeName(str(group.Name));
      for (const option of group.Options ?? []) {
        const value = str(option.Value);
        if (value === "-" || !value) continue;
        if (needles.has(placeKey(value))) {
          matchId = str(option.Id);
          matchName = value;
          niveau = groupName.startsWith("provincie") ? "provincie" : "gemeente";
          break;
        }
      }
      if (matchId) break;
    }

    if (!matchId) {
      const available = groups
        .map((group) => str(group.Name))
        .filter(Boolean)
        .join(" / ");
      return {
        uitslag: this.mapStemregio(national, { code, niveau: "land" }),
        verkiezingen: resolved.candidates,
        endpoint: meta.url,
        params: { verkiezing: code, gebied },
        access_note: [
          ...notes,
          `Gebied '${gebied}' niet gevonden voor ${code} (beschikbare niveaus: ${available || "geen"}); landelijke uitslag teruggegeven.`,
        ].join(" "),
      };
    }

    const regionUrl = `${BASE}/verkiezingen/detailJson/${encodeURIComponent(code)}/${encodeURIComponent(matchId)}`;
    const { data: regional, meta: regionMeta } = await getJson<DetailPayload>(regionUrl, REQUEST);

    const uitslag = this.mapStemregio(regional, { code, niveau });
    if (!uitslag.gebied) uitslag.gebied = matchName;

    return {
      uitslag,
      verkiezingen: resolved.candidates,
      endpoint: regionMeta.url,
      params: { verkiezing: code, gebied: matchName, stemregioId: matchId },
      access_note: notes.join(" ") || undefined,
    };
  }
}
