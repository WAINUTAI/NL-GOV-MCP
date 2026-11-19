import type { AppConfig } from "../types.js";
import { getText, SourceRequestError } from "../utils/http.js";
import { parseXml } from "../utils/xml-parser.js";

const NGR_CSW_ENDPOINT = "https://www.nationaalgeoregister.nl/geonetwork/srv/dut/csw";

/** At most this many query words go into the CQL constraint. */
const MAX_QUERY_TERMS = 8;

type XmlNode = Record<string, unknown>;

function asArray<T>(v: T | T[] | undefined): T[] {
  if (!v) return [];
  return Array.isArray(v) ? v : [v];
}

/**
 * Text of an ISO 19139 character-string property: gco:CharacterString, a gmx:Anchor
 * or a bare value. fast-xml-parser gives an element with attributes as {"#text": ...}
 * and turns numeric text ("2000") into a number.
 */
function textOf(node: unknown): string | undefined {
  if (node === null || node === undefined) return undefined;
  if (typeof node === "string" || typeof node === "number") {
    const s = String(node).trim();
    return s || undefined;
  }
  if (typeof node !== "object" || Array.isArray(node)) return undefined;
  const obj = node as XmlNode;
  return textOf(obj.CharacterString) ?? textOf(obj.Anchor) ?? textOf(obj["#text"]);
}

/**
 * The words of a query, for the CQL constraint: letters and digits only, so no quote,
 * wildcard or escape character ever reaches the constraint. GeoNetwork answers odd
 * characters in a term ("(", '"', "%") with skipped records or a Java exception.
 * One-letter words ("s" from "'s-Hertogenbosch") are dropped when longer words remain.
 */
export function ngrQueryTerms(query: string): string[] {
  const words = query.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const long = words.filter((w) => w.length > 1);
  return [...new Set(long.length ? long : words)].slice(0, MAX_QUERY_TERMS);
}

/**
 * The CQL constraint for a query.
 *
 * Every word must match (AND). Per word, `AnyText = 'w'` is GeoNetwork's full-text
 * match, which ranks by relevance ("bag" puts the BAG itself first), and
 * `AnyText like '%w%'` keeps substring hits in Dutch compounds ("kaart" in
 * "bodemkaart"); together they give the recall of LIKE with the ranking of `=`.
 *
 * Feature catalogues (ISO 19110) are left out: GeoNetwork cannot render them in the
 * ISO 19139 output schema and silently drops them from a page (only an XML comment
 * says so). For "bag" the newest matches were all feature catalogues, so the first
 * page came back with numberOfRecordsMatched=218 and zero records.
 */
export function ngrConstraint(query: string): string {
  const parts = ngrQueryTerms(query).map((w) => `(AnyText = '${w}' OR AnyText like '%${w}%')`);
  parts.push("type <> 'featureCatalog'");
  return parts.join(" AND ");
}

function malformed(message: string, endpoint: string, status: number): SourceRequestError {
  return new SourceRequestError({ message, endpoint, code: "malformed_response", status });
}

export class NgrSource {
  constructor(private readonly config: AppConfig) {}

  async search(args: { query: string; rows: number }) {
    const params = {
      service: "CSW",
      version: "2.0.2",
      request: "GetRecords",
      resultType: "results",
      typeNames: "gmd:MD_Metadata",
      elementSetName: "summary",
      maxRecords: String(args.rows),
      startPosition: "1",
      outputSchema: "http://www.isotc211.org/2005/gmd",
      constraintLanguage: "CQL_TEXT",
      constraint_language_version: "1.1.0",
      constraint: ngrConstraint(args.query),
    };

    const { data, meta } = await getText(NGR_CSW_ENDPOINT, { query: params, timeoutMs: 20_000, retries: 1 });

    let parsed: XmlNode;
    try {
      parsed = (parseXml(data) ?? {}) as XmlNode;
    } catch (error) {
      throw malformed(
        `NGR CSW gaf geen leesbare XML: ${error instanceof Error ? error.message : String(error)}`,
        meta.url,
        meta.status,
      );
    }

    const resp = parsed.GetRecordsResponse as XmlNode | undefined;
    if (!resp || typeof resp !== "object") {
      const report = parsed.ExceptionReport as XmlNode | undefined;
      const exception = report ? (asArray(report.Exception as XmlNode | XmlNode[])[0] ?? {}) : undefined;
      const exceptionText = exception ? textOf(exception.ExceptionText) : undefined;
      throw malformed(
        exception
          ? `NGR CSW gaf een foutmelding: ${exceptionText ?? "ExceptionReport zonder tekst"}`
          : "NGR CSW-antwoord bevat geen GetRecordsResponse",
        meta.url,
        meta.status,
      );
    }
    const sr = resp.SearchResults as XmlNode | undefined;
    if (!sr || typeof sr !== "object") {
      throw malformed("NGR CSW-antwoord bevat geen SearchResults", meta.url, meta.status);
    }

    const matched = Number(sr.numberOfRecordsMatched);
    const returned = Number(sr.numberOfRecordsReturned);
    if (!Number.isFinite(matched) || !Number.isFinite(returned)) {
      throw malformed("NGR CSW-antwoord mist numberOfRecordsMatched/numberOfRecordsReturned", meta.url, meta.status);
    }

    const md = asArray(sr.MD_Metadata as XmlNode | XmlNode[] | undefined).filter(
      (x): x is XmlNode => Boolean(x) && typeof x === "object",
    );
    if (returned > 0 && md.length === 0) {
      // The server says it returned records, but none parsed as gmd:MD_Metadata:
      // a format change, not an empty result.
      throw malformed(
        `NGR CSW meldt ${returned} records, maar geen enkel record is als gmd:MD_Metadata te lezen`,
        meta.url,
        meta.status,
      );
    }

    const items = md.slice(0, args.rows).map((x) => {
      const id = textOf(x.fileIdentifier) ?? "";
      const ident = (x.identificationInfo as XmlNode | undefined) ?? {};
      // Datasets carry gmd:MD_DataIdentification, services (WMS/WFS/ATOM) srv:SV_ServiceIdentification.
      const mdData = (ident.MD_DataIdentification ?? ident.SV_ServiceIdentification) as XmlNode | undefined;
      const citation = mdData?.citation as XmlNode | undefined;
      const mdCitation = citation?.CI_Citation as XmlNode | undefined;
      const title = textOf(mdCitation?.title) ?? (id || "NGR metadata");

      const abstract = textOf(mdData?.abstract);

      const keywordNodes = asArray(mdData?.descriptiveKeywords as XmlNode | XmlNode[] | undefined);
      const keywords = keywordNodes
        .flatMap((dk) => asArray((dk.MD_Keywords as XmlNode | undefined)?.keyword as unknown))
        .map((kw) => textOf(kw))
        .filter((kw): kw is string => Boolean(kw));

      const dateStamp = x.dateStamp as XmlNode | undefined;
      const date = textOf(dateStamp?.Date) ?? textOf(dateStamp?.DateTime);

      return {
        id,
        title,
        ...(abstract ? { abstract } : {}),
        ...(keywords.length ? { keywords } : {}),
        ...(date ? { date } : {}),
        url: id.startsWith("http") ? id : `https://www.nationaalgeoregister.nl/geonetwork/srv/dut/catalog.search#/metadata/${id}`,
        source: "ngr-csw",
      };
    });

    let access_note: string | undefined;
    if (!items.length && matched === 0) {
      access_note = "NGR CSW live endpoint bereikbaar, maar query gaf geen records.";
    } else if (!items.length) {
      access_note = `NGR vond ${matched} records, maar leverde er op deze pagina geen in ISO 19139-formaat (records in een ander metadataschema slaat de CSW over). Probeer een specifiekere zoekterm.`;
    }

    return {
      items,
      total: matched,
      endpoint: meta.url,
      params,
      ...(access_note ? { access_note } : {}),
    };
  }
}
