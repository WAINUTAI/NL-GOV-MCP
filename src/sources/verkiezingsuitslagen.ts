import type { AppConfig } from "../types.js";
import { getJson, getText } from "../utils/http.js";
import { placeKey, placeKeys, placeVariants } from "../utils/place-aliases.js";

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

/**
 * Pages of the election overview read at most when looking for an election of
 * a given year: the databank goes back to 1918 in pages of ten (the overview
 * links /Verkiezingen/index/1 to /18).
 */
const MAX_OVERVIEW_PAGES = 20;

/** Elections of the asked kind and year tried at most for a named area (a herindelingsverkiezing holds a few municipalities only). */
const MAX_AREA_CANDIDATES = 3;

/** The level of a result: the whole country, or one region of the databank's region lists. */
export type UitslagNiveau = "land" | "provincie" | "gemeente" | "waterschap";

export interface UitslagArgs {
  /** An election code (TK20251029), a kind ('TK', 'gemeenteraad') or empty for the most recent election. */
  verkiezing?: string;
  /** The year of the election: the newest election of that kind in that year. */
  jaar?: number;
  /** The municipality, province or waterschap; a phrase that runs on ("Tilburg bij de Tweede Kamer") matches on its longest known start. */
  gebied?: string;
  /** The level asked for: 'land' gives the national result; 'provincie' or 'gemeente' decides a name that is both (Utrecht, Groningen). */
  niveau?: UitslagNiveau;
  /** The question itself: without a gebied, the region names it holds (capitalised, as written) are looked for. */
  vraag?: string;
  /** Also return the national result next to a regional one, for comparing. */
  metLandelijk?: boolean;
}

export interface UitslagResult {
  uitslag?: GebiedUitslag;
  /** The national result next to the regional one (metLandelijk). */
  landelijk?: GebiedUitslag;
  /** The area asked for that this election does not have: the result is the national one. */
  gebiedNietGevonden?: string;
  verkiezingen: VerkiezingSummary[];
  endpoint: string;
  params: Record<string, string>;
  access_note?: string;
}

interface RegionOptionEntry {
  id: string;
  name: string;
  niveau: UitslagNiveau;
}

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
  niveau: UitslagNiveau;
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

function yearFromCode(code: string): number {
  return Number(code.slice(2, 6));
}

/** The kind prefix (TK, GR, ...) a kind typed by name or prefix stands for. */
function kindPrefix(raw: string): string | undefined {
  const upper = raw.toUpperCase();
  if (VERKIEZING_SOORTEN[upper]) return upper;
  const needle = normalizeName(raw);
  if (!needle) return undefined;
  const byName = Object.entries(VERKIEZING_SOORTEN).find(([, naam]) => {
    const name = normalizeName(naam);
    return name === needle || name.includes(needle) || needle.includes(name);
  })?.[0];
  // "TK2025": a kind prefix with more after it.
  return byName ?? (VERKIEZING_SOORTEN[upper.slice(0, 2)] ? upper.slice(0, 2) : undefined);
}

/** The level of one of the databank's region lists ("Provincie", "Gemeente", "Waterschap"). */
function niveauOfGroup(groupName: string): UitslagNiveau {
  const name = normalizeName(groupName);
  if (name.startsWith("provincie")) return "provincie";
  if (name.startsWith("waterschap")) return "waterschap";
  return "gemeente";
}

function regionOptions(payload: DetailPayload): RegionOptionEntry[] {
  return (payload.Regios?.Regios ?? []).flatMap((group) => {
    const niveau = niveauOfGroup(str(group.Name));
    return (group.Options ?? [])
      .map((option) => ({ id: str(option.Id), name: str(option.Value).trim(), niveau }))
      .filter((option) => option.id && option.name && option.name !== "-");
  });
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * One region of several with the same name (Utrecht, Groningen: a province and
 * a municipality): the level asked for; else the province for a Provinciale
 * Staten election, which is held per province; else the municipality.
 */
function pickRegion(matches: RegionOptionEntry[], niveau: UitslagNiveau | undefined, code: string): RegionOptionEntry {
  const byLevel = (level: UitslagNiveau) => matches.find((m) => m.niveau === level);
  return (
    (niveau && niveau !== "land" ? byLevel(niveau) : undefined) ??
    (code.startsWith("PS") ? byLevel("provincie") : undefined) ??
    byLevel("gemeente") ??
    matches[0]
  );
}

/**
 * The region of an election that a request names.
 *
 * The gebied first, on its longest start of whole words that is a region:
 * the place a question yields can run on ("Tilburg bij de Tweede
 * Kamerverkiezingen", as "bij" and "de" also bind names like "Wijk bij
 * Duurstede"), and the full name wins over its first word ("Bergen op Zoom",
 * not Bergen). Without a gebied, the region names in the question as written,
 * capitalised and on word boundaries (so "Groningen" does not match inside
 * "Midden-Groningen"); the longest name wins.
 */
export function matchRegion(
  options: RegionOptionEntry[],
  args: { gebied?: string; vraag?: string; niveau?: UitslagNiveau },
  code: string,
): RegionOptionEntry | undefined {
  const gebied = (args.gebied ?? "").trim();
  if (gebied) {
    const words = gebied.split(/\s+/);
    for (let n = words.length; n >= 1; n -= 1) {
      const keys = placeKeys(words.slice(0, n).join(" "));
      const matches = options.filter((o) => keys.has(placeKey(o.name)));
      if (matches.length) return pickRegion(matches, args.niveau, code);
    }
    return undefined;
  }
  const vraag = args.vraag ?? "";
  if (!vraag) return undefined;
  let longest = 0;
  let found: RegionOptionEntry[] = [];
  for (const option of options) {
    for (const variant of placeVariants(option.name)) {
      if (variant.length < longest) continue;
      if (!new RegExp(`(?<![\\p{L}\\p{N}'’-])${escapeRegExp(variant)}(?![\\p{L}\\p{N}'’-])`, "u").test(vraag)) continue;
      if (variant.length > longest) {
        longest = variant.length;
        found = [];
      }
      found.push(option);
      break;
    }
  }
  return found.length ? pickRegion(found, args.niveau, code) : undefined;
}

export class VerkiezingsuitslagenSource {
  constructor(private readonly config: AppConfig) {}

  async listVerkiezingen(): Promise<{ items: VerkiezingSummary[]; endpoint: string }> {
    const { data, meta } = await getText(OVERVIEW_URL, REQUEST);
    return { items: parseVerkiezingenOverview(data), endpoint: meta.url };
  }

  /** One page of the overview, ten elections newest first; page 1 is the overview itself. */
  private async listPage(page: number): Promise<VerkiezingSummary[]> {
    if (page <= 1) return (await this.listVerkiezingen()).items;
    const { data } = await getText(`${BASE}/Verkiezingen/index/${page}`, REQUEST);
    return parseVerkiezingenOverview(data);
  }

  /**
   * The elections a request means, newest first: an exact code; a kind
   * ("TK", "gemeenteraad") and/or a year; or nothing (the most recent
   * election). A kind without a year gives the newest election of that kind,
   * with the others of its year (a herindelingsverkiezing is a Gemeenteraad
   * election too). The overview shows the ten newest; older ones are read
   * from its further pages, as far as the year asks.
   */
  private async resolveElections(
    verkiezing: string | undefined,
    jaar: number | undefined,
  ): Promise<{ candidates: VerkiezingSummary[]; listed: VerkiezingSummary[]; note?: string; kindNote?: string }> {
    const raw = (verkiezing ?? "").trim();
    if (CODE_PATTERN.test(raw.toUpperCase())) {
      const code = raw.toUpperCase();
      return {
        candidates: [{ code, soort: soortFromCode(code), naam: soortFromCode(code), datum: dateFromCode(code), opkomst: "", url: `${BASE}/verkiezingen/detail/${code}` }],
        listed: [],
      };
    }

    const prefix = raw ? kindPrefix(raw) : undefined;
    const first = await this.listPage(1);
    if (!first.length) {
      return { candidates: [], listed: [], note: "Kon de verkiezingenlijst niet lezen van verkiezingsuitslagen.nl." };
    }
    if (raw && !prefix) {
      return {
        candidates: [],
        listed: first,
        note: `Verkiezing '${raw}' niet gevonden. Beschikbaar: ${first.map((item) => `${item.code} (${item.naam})`).join(", ")}.`,
      };
    }
    // The overview is published newest first; that order is the recency order.
    if (!prefix && jaar === undefined) {
      return {
        candidates: [first[0]],
        listed: first,
        note: `Geen verkiezing opgegeven; meest recente gebruikt (${first[0].naam}, ${first[0].datum}).`,
      };
    }

    const ofKind = (item: VerkiezingSummary) => !prefix || item.code.startsWith(prefix);
    const all: VerkiezingSummary[] = [];
    let items = first;
    for (let page = 1; page <= MAX_OVERVIEW_PAGES; page += 1) {
      if (page > 1) items = await this.listPage(page);
      const fresh = items.filter((item) => !all.some((seen) => seen.code === item.code));
      if (!fresh.length) break;
      all.push(...fresh);
      const oldest = Math.min(...fresh.map((item) => yearFromCode(item.code)));
      // A year: until the pages are past it. No year: until the newest of the kind.
      if (jaar !== undefined ? oldest < jaar : all.some(ofKind)) break;
    }

    const kindName = prefix ? VERKIEZING_SOORTEN[prefix] : "verkiezing";
    const newestOfKind = all.filter(ofKind);
    if (jaar !== undefined) {
      const inYear = newestOfKind.filter((item) => yearFromCode(item.code) === jaar);
      if (inYear.length) return { candidates: inYear, listed: first };
      if (!newestOfKind.length) {
        return { candidates: [], listed: first, note: `Geen ${kindName}-verkiezing gevonden in de databank.` };
      }
      // No election of that kind in that year: the newest one, and the answer says so.
      const fallback = newestOfKind.filter((item) => yearFromCode(item.code) === yearFromCode(newestOfKind[0].code));
      const kindNote = `Geen ${kindName}-verkiezing in ${jaar} in de databank; de meest recente gebruikt (${fallback[0].naam}, ${fallback[0].datum}).`;
      return { candidates: fallback, listed: first, note: kindNote, kindNote };
    }
    if (!newestOfKind.length) {
      return { candidates: [], listed: first, note: `Geen ${kindName}-verkiezing gevonden in de databank.` };
    }
    const year = yearFromCode(newestOfKind[0].code);
    return { candidates: newestOfKind.filter((item) => yearFromCode(item.code) === year), listed: first };
  }

  private async detail(code: string, stemregioId?: string): Promise<{ data: DetailPayload; url: string }> {
    const url = `${BASE}/verkiezingen/detailJson/${encodeURIComponent(code)}${stemregioId ? `/${encodeURIComponent(stemregioId)}` : ""}`;
    const { data, meta } = await getJson<DetailPayload>(url, REQUEST);
    return { data, url: meta.url };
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

  /**
   * The result of one election, nationally or for one region.
   *
   * The level follows the request: a gebied (or, without one, a region named
   * in `vraag`) gives that province, municipality or waterschap; nothing, or
   * niveau 'land' or the gebied "Nederland", gives the national result. A
   * name that is both a province and a municipality (Utrecht, Groningen) is
   * decided by `niveau`, else by the election (Provinciale Staten: the
   * province; any other: the municipality). An area the election does not
   * have gives the national result with `gebiedNietGevonden` and a note that
   * says so and names the levels it has.
   */
  async uitslag(args: UitslagArgs): Promise<UitslagResult> {
    const resolved = await this.resolveElections(args.verkiezing, args.jaar);
    if (!resolved.candidates.length) {
      return {
        verkiezingen: resolved.listed,
        endpoint: OVERVIEW_URL,
        params: { verkiezing: args.verkiezing ?? "", ...(args.jaar !== undefined ? { jaar: String(args.jaar) } : {}) },
        access_note: resolved.note,
      };
    }

    const notes = [resolved.note].filter(Boolean) as string[];
    let gebied = (args.gebied ?? "").trim();
    const national = placeKey(gebied) === "nederland" || args.niveau === "land";
    if (national) gebied = "";
    const vraag = national ? "" : (args.vraag ?? "");
    const candidates = resolved.candidates;

    // The national result: of a Gemeenteraad year with a herindelingsverkiezing, the general (March) election.
    const forCountry = candidates.find((c) => c.code.startsWith("GR") && c.code.slice(6, 8) === "03") ?? candidates[0];
    const countryResult = async (extraNotes: string[], gebiedNietGevonden?: string): Promise<UitslagResult> => {
      const { data, url } = await this.detail(forCountry.code);
      return {
        uitslag: this.mapStemregio(data, { code: forCountry.code, niveau: "land" }),
        ...(gebiedNietGevonden ? { gebiedNietGevonden } : {}),
        verkiezingen: resolved.listed,
        endpoint: url,
        params: { verkiezing: forCountry.code, ...(gebiedNietGevonden ? { gebied: gebiedNietGevonden } : {}) },
        access_note: [...notes, ...extraNotes].join(" ") || undefined,
      };
    };

    if (!gebied && !vraag) return countryResult([]);

    let levels = "";
    for (const [index, candidate] of candidates.slice(0, MAX_AREA_CANDIDATES).entries()) {
      const { data: countryData } = await this.detail(candidate.code);
      const options = regionOptions(countryData);
      const match = matchRegion(options, { gebied, vraag, niveau: args.niveau }, candidate.code);
      // No match: the next election of the kind and year (without a gebied and any match: the national result).
      if (!match) {
        if (index === 0) {
          levels = [...new Set((countryData.Regios?.Regios ?? []).map((g) => str(g.Name)).filter(Boolean))].join(" / ");
        }
        continue;
      }

      const { data: regional, url } = await this.detail(candidate.code, match.id);
      const uitslag = this.mapStemregio(regional, { code: candidate.code, niveau: match.niveau });
      if (!uitslag.gebied) uitslag.gebied = match.name;
      if (args.niveau && args.niveau !== "land" && args.niveau !== match.niveau) {
        notes.push(`Geen ${args.niveau} '${match.name}' bij deze verkiezing; de uitslag van de ${match.niveau} ${match.name} gegeven.`);
      }
      if (index > 0) {
        notes.push(`${match.name} hoort niet bij ${candidates[0].code}; uitslag van ${candidate.code} (${uitslag.verkiezingNaam}, ${uitslag.verkiezingDatum}).`);
      }
      return {
        uitslag,
        ...(args.metLandelijk ? { landelijk: this.mapStemregio(countryData, { code: candidate.code, niveau: "land" }) } : {}),
        verkiezingen: resolved.listed,
        endpoint: url,
        params: { verkiezing: candidate.code, gebied: match.name, niveau: match.niveau, stemregioId: match.id },
        access_note: notes.join(" ") || undefined,
      };
    }

    if (!gebied) return countryResult([]);
    const tried = candidates.slice(0, MAX_AREA_CANDIDATES).map((c) => c.code).join(", ");
    return countryResult(
      [`Gebied '${gebied}' niet gevonden bij ${tried} (niveaus van deze verkiezing: ${levels || "alleen landelijk"}); dit is de LANDELIJKE uitslag, niet die van '${gebied}'.`],
      gebied,
    );
  }
}
