import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { loadConfig } from "../src/config.js";
import { createServer } from "../src/server.js";
import { OriSource, passagesWithTerm } from "../src/sources/ori.js";
import { clearHttpCache, getHttpCacheStats } from "../src/utils/connector-runtime.js";

const config = loadConfig();
const DOC_ID = "document:notubiz:gemeente:delft:17299426";
const DOC_URL = "https://fsn1.your-objectstorage.com/woozi-dev/documents/notubiz/gemeente/delft/17299426/1-2026-09-29T11_42_31/Rapport Rekenkamer - Parkeerbeleid Delft.pdf";
/** The same link as a valid URL (spaces escaped), as the tool gives it. */
const DOC_HREF = new URL(DOC_URL).href;

/** Parts of the text of a public Delft Rekenkamer report, as ORI's markdownText has it (blank lines included). */
const DOC_TEXT = [
  "# Rekenkameronderzoek Parkeerbeleid Delft\n\n\n\nJuli 2026\n\n## **Inhoudsopgave**",
  "**2. Wat is het parkeerbeleid van de gemeente Delft?** **11**\n2.1. Wat is parkeerbeleid? 11",
  "  - De gastvrijheid wordt gediend met een concurrerend parkeertarief, zodat Delft\neen aantrekkelijke (binnen)stad blijft in de regio.",
  "  - Door het invoeren van digitalisering behaalt Delft structureel meer efficiency,\nwaarmee de toekomstvastheid en de betaalbaarheid van het parkeren gediend\nzijn.",
  "  - Nieuwe parkeernormering faciliteert maatwerk en flexibiliteit, waarmee\nruimtelijke ontwikkelingen en de bijbehorende parkeervraagstukken consistent\ninvulling kunnen krijgen",
  "  - Parking Delft BV speelt een belangrijke rol bij het onderzoek naar een integraal\nparkeerbedrijf, met het oog op het rendabeler maken van de parkeergarages.",
  "De doelstellingen in de Kadernota Parkeerbeleid 2013–2020 zijn algemeen geformuleerd.",
].join("\n\n\n");

/** GET /api/entities/<document id>, as ORI answered it (text shortened). */
const DOCUMENT = {
  entityId: DOC_ID,
  entityType: "Document",
  entityTypeLabel: "Document",
  title: "Rapport Rekenkamer - Parkeerbeleid Delft",
  organization: "Delft",
  date: "8 september 2026",
  sortDate: "2026-09-08T17:30:00Z",
  dateModified: "29 september 2026",
  dateModifiedIso: "2026-09-29T09:42:31Z",
  markdownText: DOC_TEXT,
  downloadUrl: DOC_URL,
  contentType: "application/pdf",
  pdfUrl: DOC_URL,
  meetingId: "meeting:notubiz:gemeente:delft:1424976",
  sourceUrl: "https://api.notubiz.nl/document/17299426/1",
};

/** A Delft council meeting: Notubiz nests sub-items under their heading, documents sit on the sub-item. */
const MEETING = {
  entityId: "meeting:notubiz:gemeente:delft:1431203",
  entityType: "Meeting",
  entityTypeLabel: "Vergadering",
  title: "Vergadering 2026-11-12 19:00:00",
  organization: "Delft",
  date: "12 november 2026",
  sortDate: "2026-11-12T18:00:00Z",
  sourceUrl: "https://delft.notubiz.nl/vergadering/1431203/Begrotingsraad+%2B+Algemene+beschouwingen",
  agenda: [
    { classification: "agenda_point", id: "agenda_item:notubiz:gemeente:delft:10710044", is_heading: false, number: "1.", order: 1, title: "Opening en mededelingen" },
    {
      agenda_items: [
        {
          classification: "agenda_point",
          id: "agenda_item:notubiz:gemeente:delft:10710213",
          is_heading: false,
          number: "4.1",
          order: 1,
          parent: "agenda_item:notubiz:gemeente:delft:10710046",
          title: "Programmabegroting 2027-2030 (2640572)",
          documents: [
            {
              content_type: "application/pdf",
              file_name: "M 4_1_18 Motie Energiecoöperaties aan zet voor buurt-energiehubs - Volt, PRO.pdf",
              id: "document:notubiz:gemeente:delft:17731017",
              name: "M 4.1.18 Motie Energiecoöperaties aan zet voor buurt-energiehubs - Volt, PRO",
              original_url: "https://api.notubiz.nl/document/17731017/1",
              downloadUrl: "/api/entities/document%3Anotubiz%3Agemeente%3Adelft%3A17731017/pdf",
            },
          ],
        },
      ],
      classification: "agenda_point",
      id: "agenda_item:notubiz:gemeente:delft:10710046",
      is_heading: false,
      number: "4.",
      order: 7,
      title: "Bespreekagenda",
    },
  ],
  motions: [
    { id: "motion:notubiz:gemeente:delft:1229856", name: "M 4.1.17 Motie Gemeentelijk initiatief voor een energy hub Volt (Verworpen)", motion_type: "Moties", status: "Verworpen", result: "verworpen", parties: ["Volt"] },
  ],
  recordings: [{ id: "recording:notubiz:gemeente:delft:405851", media_type: "video", transcript_kind: "asr", segments: [{ start_seconds: 0, end_seconds: 10, text: "Goedenavond" }] }],
};

/** A Utrecht amendment with its text and the votes (names left out). */
const MOTION = {
  entityId: "motion:ibabs:gemeente:utrecht:acbdc311-654b-4b06-b7b5-c8633c748986",
  entityType: "Motion",
  entityTypeLabel: "Motie",
  title: "A74 Geen betaald parkeren op zondagochtend",
  organization: "Utrecht",
  date: "12 november 2026",
  sortDate: "2026-11-12T09:00:00Z",
  markdownText: "# Amendement: Geen betaald parkeren op zondagochtend\n\nDe gemeenteraad van Utrecht, in vergadering bijeen op 12 november 2026",
  downloadUrl: "https://fsn1.your-objectstorage.com/woozi-dev/documents/ibabs/gemeente/utrecht/14ecd885-f4d4-4dfc-b16a-6ff94725fcc9/v0-unknown/A74.pdf",
  pdfEntityId: "document:ibabs:gemeente:utrecht:14ecd885-f4d4-4dfc-b16a-6ff94725fcc9",
  meetingId: "meeting:ibabs:gemeente:utrecht:4581f02b-2921-4364-b829-72e1c60a431e",
  motion: {
    name: "A74 Geen betaald parkeren op zondagochtend",
    motion_type: "Amendementen",
    status: "Amendement verworpen",
    result: "verworpen",
    tally: { against: 2, in_favour: 1 },
    votes: [
      { group_name: "Partij voor de Dieren", option: "tegen" },
      { group_name: "GroenLinks-PvdA", option: "tegen" },
      { group_name: "CDA", option: "voor" },
    ],
  },
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

/** Answers GET /api/entities/<id> from `entities` (by decoded id); anything else is a 404. */
function mockEntities(entities: Record<string, unknown>, status?: number) {
  const calls: URL[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      calls.push(url);
      if (status) return json({ code: "x", error: "x" }, status);
      const id = decodeURIComponent(url.pathname.replace(/^\/api\/entities\//, ""));
      return id in entities ? json(entities[id]) : json({ code: "entity_not_found", error: "Niet gevonden" }, 404);
    }),
  );
  return calls;
}

beforeEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  clearHttpCache();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("passagesWithTerm", () => {
  it("returns each paragraph with the term and its neighbours, merged when they touch", () => {
    const found = passagesWithTerm(DOC_TEXT, "parkeernormering");
    expect(found.hits).toBe(1);
    expect(found.allWords).toBe(false);
    expect(found.passages).toHaveLength(1);
    expect(found.passages[0]).toContain("concurrerend parkeertarief");
    expect(found.passages[0]).toContain("Nieuwe parkeernormering");
    expect(found.passages[0]).toContain("Kadernota Parkeerbeleid");
    expect(found.passages[0]).not.toContain("Inhoudsopgave");
  });

  it("ignores case and accents, falls back to all words, and finds nothing for a missing term", () => {
    expect(passagesWithTerm("Één Parkeerplaats.\n\nAnders.", "een parkeerplaats").hits).toBe(1);
    // Every word, but in no one paragraph together.
    expect(passagesWithTerm(DOC_TEXT, "parking digitalisering").passages).toHaveLength(0);
    const loose = passagesWithTerm(DOC_TEXT, "Delft digitalisering");
    expect(loose.allWords).toBe(true);
    expect(loose.passages[0]).toContain("digitalisering");
    expect(passagesWithTerm(DOC_TEXT, "stikstof")).toEqual({ passages: [], hits: 0, allWords: false });
  });
});

describe("OriSource.getDocument", () => {
  it("returns a document's text with its metadata, from the entity endpoint", async () => {
    const calls = mockEntities({ [DOC_ID]: DOCUMENT });
    const out = await new OriSource(config).getDocument({ entity_id: DOC_ID });

    expect(calls[0].href).toBe("https://openraadsinformatie.nl/api/entities/document%3Anotubiz%3Agemeente%3Adelft%3A17299426");
    expect(out.item).toMatchObject({
      id: DOC_ID,
      title: "Rapport Rekenkamer - Parkeerbeleid Delft",
      type: "Document",
      organization: "Delft",
      organization_type: "gemeente",
      source_system: "Notubiz",
      publishedAt: "2026-09-08T17:30:00Z",
      date_modified: "2026-09-29",
      url: DOC_HREF,
      download_url: DOC_HREF,
      source_url: "https://api.notubiz.nl/document/17299426/1",
      meeting_id: "meeting:notubiz:gemeente:delft:1424976",
      text_available: true,
      text: DOC_TEXT,
      text_format: "markdown",
      text_chars: DOC_TEXT.length,
      text_total_chars: DOC_TEXT.length,
      text_truncated: false,
    });
    expect(out.item?.next_offset).toBeUndefined();
    expect(out.access_note).toContain("automatische extractie");
  });

  it("caps the text at max_chars and continues from next_offset", async () => {
    mockEntities({ [DOC_ID]: DOCUMENT });
    const source = new OriSource(config);
    const first = await source.getDocument({ entity_id: DOC_ID, max_chars: 100 });
    expect(first.item?.text).toBe(DOC_TEXT.slice(0, 100));
    expect(first.item?.text_truncated).toBe(true);
    expect(first.item?.next_offset).toBe(100);
    expect(first.access_note).toContain("Lees verder met offset 100");

    const second = await source.getDocument({ entity_id: DOC_ID, max_chars: 100_000, offset: 100 });
    expect(second.item?.text).toBe(DOC_TEXT.slice(100));
    expect(second.item?.offset).toBe(100);
    expect(second.item?.text_truncated).toBe(false);
  });

  it("returns only the passages with a zoekterm, and reports pagina instead of applying it", async () => {
    mockEntities({ [DOC_ID]: DOCUMENT });
    const out = await new OriSource(config).getDocument({ entity_id: DOC_ID, zoekterm: "Parkeernormering", pagina: "3-5" });
    expect(out.item?.zoekterm_hits).toBe(1);
    expect(out.item?.zoekterm_passages).toBe(1);
    expect(out.item?.zoekterm_match).toBe("letterlijk");
    expect(String(out.item?.text)).toContain("Nieuwe parkeernormering");
    expect(String(out.item?.text)).not.toContain("Inhoudsopgave");
    expect(out.params.pagina).toBe("3-5");
    expect(out.access_note).toContain("pagina '3-5' is niet toegepast");
  });

  it("lists a meeting's agenda, sub-items included, with its documents and motions", async () => {
    mockEntities({ [MEETING.entityId]: MEETING });
    const out = await new OriSource(config).getDocument({ entity_id: MEETING.entityId });
    expect(out.item?.url).toBe(MEETING.sourceUrl);
    expect(out.item?.agenda).toEqual([
      { number: "1.", title: "Opening en mededelingen" },
      { number: "4.", title: "Bespreekagenda" },
      { number: "4.1", title: "Programmabegroting 2027-2030 (2640572)", documents: [{ id: "document:notubiz:gemeente:delft:17731017", name: "M 4.1.18 Motie Energiecoöperaties aan zet voor buurt-energiehubs - Volt, PRO" }] },
    ]);
    expect(out.item?.motions).toEqual([{ id: "motion:notubiz:gemeente:delft:1229856", name: "M 4.1.17 Motie Gemeentelijk initiatief voor een energy hub Volt (Verworpen)", result: "verworpen" }]);
    expect(out.item?.recordings).toBe(1);
    expect(out.item?.recordings_with_transcript).toBe(1);
    expect(out.item?.text_available).toBe(false);
    expect(out.access_note).toContain("3 agendapunten met 1 documenten");
  });

  it("gives a motion's outcome, votes per party and text", async () => {
    mockEntities({ [MOTION.entityId]: MOTION });
    const out = await new OriSource(config).getDocument({ entity_id: MOTION.entityId });
    expect(out.item?.motion).toEqual({
      name: "A74 Geen betaald parkeren op zondagochtend",
      motion_type: "Amendementen",
      status: "Amendement verworpen",
      result: "verworpen",
      tally: { against: 2, in_favour: 1 },
      votes: 3,
      votes_by_party: { "Partij voor de Dieren": { voor: 0, tegen: 1 }, "GroenLinks-PvdA": { voor: 0, tegen: 1 }, CDA: { voor: 1, tegen: 0 } },
    });
    expect(out.item?.text_entity_id).toBe(MOTION.pdfEntityId);
    expect(out.item?.text_available).toBe(true);
    expect(String(out.item?.text)).toContain("Geen betaald parkeren op zondagochtend");
  });

  it("says when ORI extracted no text from a document", async () => {
    mockEntities({ [DOC_ID]: { ...DOCUMENT, markdownText: "" } });
    const out = await new OriSource(config).getDocument({ entity_id: DOC_ID });
    expect(out.item?.text_available).toBe(false);
    expect(out.item?.text_unavailable_reason).toBe("no_extracted_text");
    expect(out.access_note).toContain(DOC_HREF);
  });

  it("tells an unknown entity from a removed one", async () => {
    mockEntities({});
    const unknown = await new OriSource(config).getDocument({ entity_id: "document:notubiz:gemeente:delft:1" });
    expect(unknown.item).toBeUndefined();
    expect(unknown.not_found).toBe("entity");
    expect(unknown.access_note).toContain("HTTP 404");

    mockEntities({}, 410);
    const removed = await new OriSource(config).getDocument({ entity_id: "document:ibabs:gemeente:harderwijk:abc" });
    expect(removed.not_found).toBe("removed");
    expect(removed.access_note).toContain("verwijderd");
  });

  it("refuses an id that is not an entity id, without a request", async () => {
    const calls = mockEntities({});
    await expect(new OriSource(config).getDocument({ entity_id: "1731608" })).rejects.toThrow("geen ORI-entity-id");
    await expect(new OriSource(config).getDocument({ entity_id: "document:../../admin" })).rejects.toThrow("geen ORI-entity-id");
    expect(calls).toHaveLength(0);
  });

  it("keeps a document's text out of the shared HTTP cache", async () => {
    mockEntities({ [DOC_ID]: DOCUMENT });
    await new OriSource(config).getDocument({ entity_id: DOC_ID });
    expect(getHttpCacheStats().entries).toBe(0);
  });
});

describe("ori_document_get tool", () => {
  async function callRaw(args: Record<string, unknown>): Promise<{ isError?: boolean; content: Array<{ text: string }> }> {
    const server = createServer();
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "ori-test", version: "1.0.0" });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    try {
      return (await client.callTool({ name: "ori_document_get", arguments: args })) as { isError?: boolean; content: Array<{ text: string }> };
    } finally {
      await client.close();
      await server.close();
    }
  }
  const call = async (args: Record<string, unknown>) => JSON.parse((await callRaw(args)).content[0].text) as Record<string, any>;

  it("returns one record with the text and a summary of what came back", async () => {
    mockEntities({ [DOC_ID]: DOCUMENT });
    const payload = await call({ entity_id: DOC_ID, max_chars: 200 });
    expect(payload.summary).toBe(`ORI document 'Rapport Rekenkamer - Parkeerbeleid Delft' (Delft) — 200 van ${DOC_TEXT.length} tekens (afgekapt)`);
    expect(payload.records).toHaveLength(1);
    expect(payload.records[0]).toMatchObject({ source_name: "ori", canonical_url: DOC_HREF, date: "2026-09-08T17:30:00Z" });
    expect(payload.records[0].data.next_offset).toBe(200);
  });

  it("returns an empty result that says so for an unknown entity", async () => {
    mockEntities({});
    const payload = await call({ entity_id: "document:notubiz:gemeente:delft:1" });
    expect(payload.records).toEqual([]);
    expect(payload.summary).toBe("ORI-record document:notubiz:gemeente:delft:1 niet gevonden");
  });

  it("rejects the old index and id arguments", async () => {
    const result = await callRaw({ index: "ori_delft", id: "1731608" });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("entity_id");
  });

  it("returns an error with a suggestion, not an empty result, when ORI fails", async () => {
    mockEntities({}, 500);
    const payload = await call({ entity_id: DOC_ID });
    expect(payload.error).toBe("http_error");
    expect(payload.suggestion).toContain("dit zegt niet dat het document niet bestaat");
  });
});
