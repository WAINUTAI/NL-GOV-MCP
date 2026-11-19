import { beforeEach, describe, expect, it, vi } from "vitest";
import { NgrSource, ngrConstraint, ngrQueryTerms } from "../src/sources/ngr.js";
import { SourceRequestError } from "../src/utils/http.js";
import { clearHttpCache } from "../src/utils/connector-runtime.js";
import { htmlResponse, testConfig, xmlResponse } from "./helpers/config.js";

/*
 * Fixtures follow what the NGR CSW (GeoNetwork 4) returned live on 19 Nov 2026 for
 * typeNames=gmd:MD_Metadata, outputSchema=gmd, elementSetName=summary, trimmed to the
 * elements the connector reads. Namespace declarations sit on inner elements, as they do live.
 */

const NS = 'xmlns:gco="http://www.isotc211.org/2005/gco" xmlns:gmx="http://www.isotc211.org/2005/gmx" xmlns:srv="http://www.isotc211.org/2005/srv" xmlns:geonet="http://www.fao.org/geonetwork"';

const datasetRecord = `
    <gmd:MD_Metadata xmlns:gmd="http://www.isotc211.org/2005/gmd" xsi:schemaLocation="http://www.isotc211.org/2005/gmd http://schemas.opengis.net/iso/19139/20060504/gmd/gmd.xsd">
      <gmd:fileIdentifier ${NS}>
        <gco:CharacterString>aa3b5e6e-7baa-40c0-8972-3353e927ec2f</gco:CharacterString>
      </gmd:fileIdentifier>
      <gmd:dateStamp ${NS}>
        <gco:Date>2026-11-05</gco:Date>
      </gmd:dateStamp>
      <gmd:identificationInfo ${NS}>
        <gmd:MD_DataIdentification>
          <gmd:citation>
            <gmd:CI_Citation>
              <gmd:title>
                <gco:CharacterString>Basisregistratie Adressen en gebouwen (BAG)</gco:CharacterString>
              </gmd:title>
              <gmd:date><gmd:CI_Date><gmd:date><gco:Date>2013-02-18</gco:Date></gmd:date></gmd:CI_Date></gmd:date>
            </gmd:CI_Citation>
          </gmd:citation>
          <gmd:abstract>
            <gco:CharacterString>De Basisregistratie Adressen en Gebouwen (BAG) is de landelijke basisregistratie waarin gegevens over adressen en gebouwen in Nederland op uniforme wijze worden vastgelegd.</gco:CharacterString>
          </gmd:abstract>
        </gmd:MD_DataIdentification>
      </gmd:identificationInfo>
    </gmd:MD_Metadata>`;

const serviceRecord = `
    <gmd:MD_Metadata xmlns:gmd="http://www.isotc211.org/2005/gmd" xsi:schemaLocation="http://www.isotc211.org/2005/gmd  http://schemas.opengis.net/csw/2.0.2/profiles/apiso/1.0.0/apiso.xsd ">
      <gmd:fileIdentifier ${NS}>
        <gco:CharacterString>a0ad469d-be1b-4d38-b699-faf946666bcc</gco:CharacterString>
      </gmd:fileIdentifier>
      <gmd:dateStamp ${NS}>
        <gco:Date>2026-01-21</gco:Date>
      </gmd:dateStamp>
      <gmd:identificationInfo ${NS}>
        <srv:SV_ServiceIdentification>
          <gmd:citation>
            <gmd:CI_Citation>
              <gmd:title>
                <gco:CharacterString xmlns:gco="http://www.isotc211.org/2005/gco">BAG ATOM</gco:CharacterString>
              </gmd:title>
            </gmd:CI_Citation>
          </gmd:citation>
          <gmd:abstract>
            <gco:CharacterString>De gegevens in deze Atom downloadservice bestaan uit de downloads van BAG gegevens.</gco:CharacterString>
          </gmd:abstract>
          <gmd:descriptiveKeywords>
            <gmd:MD_Keywords>
              <gmd:keyword><gco:CharacterString>Adressen</gco:CharacterString></gmd:keyword>
              <gmd:keyword><gmx:Anchor xlink:href="http://inspire.ec.europa.eu/theme/bu" xmlns:xlink="http://www.w3.org/1999/xlink">Gebouwen</gmx:Anchor></gmd:keyword>
            </gmd:MD_Keywords>
          </gmd:descriptiveKeywords>
          <srv:serviceType><gco:LocalName codeSpace="www.w3c.org">download</gco:LocalName></srv:serviceType>
        </srv:SV_ServiceIdentification>
      </gmd:identificationInfo>
    </gmd:MD_Metadata>`;

/** What GeoNetwork writes in place of a record it cannot render as ISO 19139 (an ISO 19110 feature catalogue). */
const skippedComment = `
    <!--OutputSchema 'gmd' not supported for metadata with '69614537' (iso19110).
Corresponding XSL transformation 'gmd-summary.xsl' (or 'gmd.xsl') does not exist for this schema.
The record will not be returned in response.-->`;

function getRecordsResponse(args: { matched: number; returned: number; body: string }): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<csw:GetRecordsResponse xmlns:csw="http://www.opengis.net/cat/csw/2.0.2" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://www.opengis.net/cat/csw/2.0.2 http://schemas.opengis.net/csw/2.0.2/CSW-discovery.xsd">
  <csw:SearchStatus timestamp="2026-11-19T09:53:26.03796Z" />
  <csw:SearchResults numberOfRecordsMatched="${args.matched}" numberOfRecordsReturned="${args.returned}" elementSet="summary" nextRecord="${args.returned + 1}">${args.body}
  </csw:SearchResults>
</csw:GetRecordsResponse>`;
}

function stubCsw(response: () => Response) {
  const fetchMock = vi.fn(async () => response());
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function requestedConstraint(fetchMock: ReturnType<typeof stubCsw>): string {
  const url = (fetchMock.mock.calls[0] as unknown as [string])[0];
  return new URL(url).searchParams.get("constraint") ?? "";
}

describe("NGR CQL constraint", () => {
  it("requires every word, ranks by full-text match, keeps substring hits and leaves out feature catalogues", () => {
    expect(ngrConstraint("natura 2000")).toBe(
      "(AnyText = 'natura' OR AnyText like '%natura%') AND (AnyText = '2000' OR AnyText like '%2000%') AND type <> 'featureCatalog'",
    );
  });

  it("lets no quote, wildcard or escape character into the constraint", () => {
    expect(ngrQueryTerms("O'Brien")).toEqual(["brien"]);
    expect(ngrQueryTerms("100% dekking_x \\ 'test'")).toEqual(["100", "dekking", "test"]);
    expect(ngrQueryTerms("'s-Hertogenbosch")).toEqual(["hertogenbosch"]);
    expect(ngrConstraint("x' OR '1'='1")).not.toMatch(/'1'='1/);
    for (const q of ["O'Brien", "100%", "a_b", "x(y", 'a"b', "foo*"]) {
      const terms = ngrQueryTerms(q);
      for (const t of terms) expect(t).toMatch(/^[\p{L}\p{N}]+$/u);
    }
  });

  it("keeps a one-letter word when it is the only word", () => {
    expect(ngrQueryTerms("x")).toEqual(["x"]);
    expect(ngrConstraint("")).toBe("type <> 'featureCatalog'");
  });
});

describe("NgrSource.search", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    clearHttpCache();
  });

  it("parses datasets and services, with the matched total", async () => {
    const fetchMock = stubCsw(() =>
      xmlResponse(getRecordsResponse({ matched: 204, returned: 2, body: datasetRecord + serviceRecord })),
    );
    const out = await new NgrSource(testConfig).search({ query: "bag", rows: 20 });

    expect(requestedConstraint(fetchMock)).toBe(
      "(AnyText = 'bag' OR AnyText like '%bag%') AND type <> 'featureCatalog'",
    );
    expect(out.total).toBe(204);
    expect(out.access_note).toBeUndefined();
    expect(out.items).toHaveLength(2);
    expect(out.items[0]).toEqual({
      id: "aa3b5e6e-7baa-40c0-8972-3353e927ec2f",
      title: "Basisregistratie Adressen en gebouwen (BAG)",
      abstract: expect.stringContaining("landelijke basisregistratie"),
      date: "2026-11-05",
      url: "https://www.nationaalgeoregister.nl/geonetwork/srv/dut/catalog.search#/metadata/aa3b5e6e-7baa-40c0-8972-3353e927ec2f",
      source: "ngr-csw",
    });
    // A service record (srv:SV_ServiceIdentification) gets its own title, not its id.
    expect(out.items[1]).toMatchObject({
      id: "a0ad469d-be1b-4d38-b699-faf946666bcc",
      title: "BAG ATOM",
      abstract: expect.stringContaining("Atom downloadservice"),
      keywords: ["Adressen", "Gebouwen"],
      date: "2026-01-21",
    });
  });

  it("reports a real zero-hit search as 'geen records'", async () => {
    stubCsw(() => xmlResponse(getRecordsResponse({ matched: 0, returned: 0, body: "" })));
    const out = await new NgrSource(testConfig).search({ query: "xyzzyqq", rows: 20 });

    expect(out.items).toEqual([]);
    expect(out.total).toBe(0);
    expect(out.access_note).toBe("NGR CSW live endpoint bereikbaar, maar query gaf geen records.");
  });

  it("does not call a page of skipped records 'geen records'", async () => {
    // Before the fix, "bag" got exactly this answer: 218 matches, a page of feature catalogues, 0 records.
    stubCsw(() =>
      xmlResponse(getRecordsResponse({ matched: 218, returned: 0, body: skippedComment + skippedComment })),
    );
    const out = await new NgrSource(testConfig).search({ query: "bag", rows: 2 });

    expect(out.items).toEqual([]);
    expect(out.total).toBe(218);
    expect(out.access_note).toContain("NGR vond 218 records");
    expect(out.access_note).not.toContain("geen records");
  });

  it("fails loudly when records are announced but none parse as gmd:MD_Metadata", async () => {
    const dublinCore = `
    <csw:SummaryRecord xmlns:dc="http://purl.org/dc/elements/1.1/">
      <dc:identifier>f6b9e22a-6c2e-410c-9ab1-5e2af1ca2023</dc:identifier>
      <dc:title>BAG feature catalogus</dc:title>
    </csw:SummaryRecord>`;
    stubCsw(() => xmlResponse(getRecordsResponse({ matched: 218, returned: 1, body: dublinCore })));

    const err = await new NgrSource(testConfig).search({ query: "bag", rows: 5 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SourceRequestError);
    expect((err as SourceRequestError).code).toBe("malformed_response");
    expect((err as SourceRequestError).message).toContain("1 records");
  });

  it("surfaces an OWS ExceptionReport as an error", async () => {
    stubCsw(() =>
      xmlResponse(`<?xml version="1.0" encoding="UTF-8"?>
<ows:ExceptionReport xmlns:ows="http://www.opengis.net/ows" version="1.2.0">
  <ows:Exception exceptionCode="NoApplicableCode">
    <ows:ExceptionText>java.lang.RuntimeException: java.util.UnknownFormatConversionException: Conversion = '"'</ows:ExceptionText>
  </ows:Exception>
</ows:ExceptionReport>`),
    );
    const err = await new NgrSource(testConfig).search({ query: "bag", rows: 5 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SourceRequestError);
    expect((err as SourceRequestError).message).toContain("UnknownFormatConversionException");
  });

  it("fails on an answer that is not a CSW response", async () => {
    stubCsw(() => htmlResponse("<!doctype html><html><body>Onderhoud</body></html>"));
    const err = await new NgrSource(testConfig).search({ query: "bag", rows: 5 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SourceRequestError);
    expect((err as SourceRequestError).code).toBe("malformed_response");
  });
});
