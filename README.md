# NL-GOV-MCP

Dutch public-sector data is scattered across many sources that do not natively work together. CBS does not know what Tweede Kamer publishes. BAG does not know what DUO knows. Rechtspraak is disconnected from Rijksbegroting.

`NL-GOV-MCP` connects what the Dutch government has not connected itself: **one interface, many sources, one question, one answer — with provenance**.

It is an open-source [Model Context Protocol](https://modelcontextprotocol.io/) server that lets AI assistants search, combine, and return data from Dutch public-sector sources. Built by [WAINUT](https://www.wainut.ai), a Dutch AI company from Capelle aan den IJssel for AI training, AI consulting and AI talent, and maker of the Dutch language model Walnoot 8B.

## What can you do with this?

Ask in plain Dutch or English. The server routes to the right sources, retrieves data, and returns structured results with source traceability.

Examples:
- *"Hoeveel sociale huurwoningen zijn er gebouwd in Rotterdam sinds 2020?"* → combines relevant housing/statistics sources
- *"Wat heeft de Tweede Kamer besloten over stikstof afgelopen maand?"* → parliamentary search with temporal parsing
- *"Welke basisscholen zijn er in Tilburg?"* → real per-school records from DUO (address, denomination, BRIN)
- *"Welke middelbare school scoort het best?"* → DUO exam results per school location (pass rate, average marks)
- *"Wat besteedt provincie Overijssel aan?"* → TenderNed procurement notices and awards
- *"Hoe stemde Tilburg bij de Tweede Kamerverkiezingen?"* → Kiesraad results per party
- *"Toon alle rechtspraak over huurrecht dit jaar"* → Rechtspraak search with date-aware mapping
- *"Wat is de luchtkwaliteit in Utrecht?"* → live Luchtmeetnet measurements from that city’s own stations
- *"Geef me de rijksbegroting voor onderwijs"* → Rijksbegroting search + chapter navigation
- *"Hoe is Richtlijn (EU) 2016/680 omgezet in Nederland?"* → EUR-Lex/CELLAR: the Dutch transposition measures with their Staatsblad reference
- *"Welke regels gelden op Brennerbaan 150 in Utrecht?"* → DSO: the omgevingsdocumenten of gemeente, waterschap, provincie and Rijk at that address (with `DSO_API_KEY`)

## How is this different from data.overheid.nl?

`data.overheid.nl` is primarily a catalog that tells you where data lives.

`NL-GOV-MCP` actively retrieves and normalizes data across many sources, can combine cross-source results, and returns a consistent MCP response contract ready for assistants and automations.

## Sources (55 connectors, 96 tools)

| Source | What it covers |
|---|---|
| CBS | Statistics Netherlands (demographics, economy, housing, labour; v4/v3 + fallback) |
| Tweede Kamer | Parliamentary documents (AND keyword search on title and subject), OData search on every entity, votes linked to their decision and zaak, member info, and what was said in plenary and committee debates (the verslagen: speaker, fractie, time and text per spreekbeurt); single-document retrieval can resolve resource URLs and extract text from PDF and Word files |
| Gehoord.de (third party) | Full-text search in automatic transcripts of every Tweede Kamer and Eerste Kamer debate since 31 March 2026, newest first, including debates still live; the debates now or on a day; one debate with its speakers and the fragments around a hit, with a link to the video moment. Each Tweede Kamer hit comes back with its fragment from the official verslag (Gegevensmagazijn) where there is one; otherwise the transcript with a status saying why. Made by Jeroen Wollaars from the official public broadcasts, used with his permission; the transcript is not an official source and not for quoting (requires `GEHOORD_KEY`) |
| Officiële Bekendmakingen | Official publications (SRU/XML): search by topic, publisher, journal (publicatieblad) and date, sorted by relevance or date; lookup with PDF/HTML/XML links and optional text |
| Rijksoverheid | National government news/document search via the Rijksoverheid.nl RSS platform (server-side keyword and date filter) + school holidays |
| Rijksbegroting | National budget data + chapter helper |
| DUO | Per-school records (po/vo/mbo/ho addresses), per-location exam results, education dataset catalogue + RIO adapter |
| data.overheid.nl | National open data catalog (CKAN) |
| Overheid API register | API directory (requires `OVERHEID_API_KEY`) |
| KNMI | Weather datasets/files, warnings, earthquakes (requires `KNMI_API_KEY`) |
| PDOK / BAG | Geospatial search, BAG address registry, and authoritative per-address detail (oppervlakte, bouwjaar, gebruiksdoelen) via Kadaster Individuele Bevragingen REST API |
| Rechtspraak | Court rulings via official `uitspraken.rechtspraak.nl` search backend; one ruling or AG-conclusie by ECLI from the open data service (metadata, relations, beslissing, overwegingen, sections or the paragraphs with a term) |
| RDW | Vehicle open data |
| Luchtmeetnet | Live air quality measurements per city/station (NO2, PM10, PM2.5, O3) |
| Rijkswaterstaat | Water data catalog + real-time measurements |
| NDW | Traffic discovery/metadata |
| ORI | Open Raadsinformatie (the OpenBesluitvorming platform, `openraadsinformatie.nl/api`): council documents, meetings and motions of municipalities, provinces and water boards; the text of one document, or only the passages with a term; a meeting's agenda and a motion's votes |
| NGR | National Geo Register (CSW metadata) |
| Ruimtelijkeplannen.nl (Wro/Bro) | Vigerende, ontwerp en vervallen ruimtelijke plannen via PDOK WMS, met status- en gemeentefilter |
| RIVM | Public-health discovery |
| Kadaster BAG (Linked Data) | SPARQL access to building/address linked data |
| RCE (Linked Data) | SPARQL access to cultural heritage linked data |
| Eurostat | EU statistics search + preview |
| data.europa.eu | EU open data catalog |
| DSO Omgevingsdocumenten | Omgevingsplannen, -visies, programma's, omgevingsverordeningen, waterschapsverordeningen, voorbereidingsbesluiten en projectbesluiten onder de Omgevingswet: per adres (alle bestuurslagen), per bevoegd gezag (code of naam), per provincie met haar gemeenten of in de hele catalogus, ook op een eerdere datum, en ontwerpen met inzagetermijn en bekendmaking; met links naar de leesbare tekst en de regeltekst zelf als platte tekst (zoekterm, ook in de voorbeschermingsregels; artikel; inhoudsopgave; wat een ontwerp wijzigt). Vereist `DSO_API_KEY` |
| data.politie.nl | Registered crime & nuisance figures per municipality/district/neighbourhood (CBS dataderden OData) |
| CBS Iv3 | Municipal & provincial finances — budgets, annual accounts, task fields (dataderden OData) |
| PDOK Bestuurlijke Gebieden | Official municipality/province boundaries and codes (OGC API Features) |
| PDOK Kadastrale Kaart (BRK) | Cadastral parcels, boundaries and designations (OGC API Features) |
| PDOK BAG panden en verblijfsobjecten | Buildings and units per bbox with bouwjaar, status and gebruiksdoel, filterable on status (bouwvergunning verleend, bouw gestart, verbouwing, gesloopt, gevormd), bouwjaar and gebruiksdoel, with an exact count (BAG WFS; ended statuses from the BAG OGC API) |
| wetten.overheid.nl (BWB) | Consolidated national laws, decrees and regulations (KOOP SRU): one current version per regeling, or the version on a peildatum; the text of an artikel (or lid), the artikelen with a term or the table of contents, as geldig on any day |
| CVDR | Local & regional regulations of municipalities, provinces and water authorities, filterable by issuing organisation (KOOP SRU) |
| NED | National Energy Dashboard — generation/consumption per source + forecasts (requires `NED_API_KEY`) |
| EP-Online | Building energy labels per address / BAG id (RVO, requires `EP_ONLINE_API_KEY`) |
| BRO | Basisregistratie Ondergrond — groundwater, CPT soundings, borings (keyless REST) |
| NS Reisinformatie | Train travel advice, departures/arrivals and disruptions (requires `NS_API_KEY`) |
| OVapi / NDOV | Realtime public-transport departures per stop + GTFS |
| BRON verkeersongevallen | Registered road-traffic accidents with location & severity (Rijkswaterstaat WFS) |
| DNB Statistics | Interest rates, exchange rates, mortgages, savings, pensions, insurers, payments, balance of payments: a built-in catalogue of 88 datasets (searchable without key); data requires `DNB_API_KEY` |
| NZa Zorgbeeld | Current waiting times for medical-specialist care per institution |
| Register Overheidsorganisaties | All Dutch government organisations + TOOI identifiers, searchable by name or abbreviation (KOOP) |
| TenderNed | Public procurement — tender notices, awards, market consultations, filterable by contracting authority; detail with CPV/NUTS codes, winners and award values, and PDF text |
| Tuchtrecht | Disciplinary rulings for regulated professions (healthcare, bar, notaries, accountants, vets) — not on Rechtspraak.nl |
| Samenwerkende Catalogi | National index of products/services offered by municipalities, provinces and water authorities (KOOP SRU) |
| BRP Gewaspercelen (RVO) | Agricultural parcels with crop, category, area and polygon (PDOK WFS) |
| Kiesraad Verkiezingsuitslagen | Election results per party, nationally and per province/municipality, incl. turnout |
| EUR-Lex / CELLAR (EU) | EU legislation by CELEX or citation, title and document-number search, amending acts, and Dutch national transposition measures per directive (keyless SPARQL; only the Official Journal is authentic, reuse with attribution) |
| LiDO (Linked Data Overheid) | References to and from a ruling (ECLI), law article (BWB), EU act (CELEX) or Staatsblad/Staatscourant publication: counts per document type, and the paged list of linked documents with direction and source URL (CC0) |
| Algoritmeregister | Algorithms and AI systems published by government organisations (algoritmes.overheid.nl, BZK): search by keywords, organisation, status, publication category and theme |
| WODC | Research reports of the Wetenschappelijk Onderzoek- en Datacentrum (Justitie en Veiligheid) since 1974: search in metadata and full text, filter by date, series, project number or author; per report its files and text (keyless DSpace REST API) |
| Algemene Rekenkamer | Audit reports, verantwoordingsonderzoek and letters on rekenkamer.nl (the site's own RSS search; title and teaser, at most 20 per query) |
| SCP | Rapporten, kerncijfers and Burgerperspectieven of the Sociaal en Cultureel Planbureau on scp.nl (the site's own RSS search; title and teaser, at most 20 per query) |
| RVO subsidies | Subsidies and financing schemes of RVO (open data catalogue of rvo.nl, CC0, searched in full): keywords, target group, subject, sector and country; status, application period and budget as the public rvo.nl page shows them; one regeling in full with its legal references and downloads |
| NWO and ZonMw | Open calls and subsidy rounds of NWO (with SIA, NKO and Open Science NL) and ZonMw: status as the sites show it, budget, start and deadline; one call with all its dates, budget, documents and text |
| EU Funding & Tenders Portal | EU calls for proposals (Horizon Europe, LIFE, Digital Europe, Creative Europe, ...), cascade funding and EuropeAid calls: status, all deadlines, budget per topic and the call's budget overview; outdated index copies left out and counted |

## Key features

### Consistent response contract
Every tool returns the same shape:
- `summary`
- `records[]`
- `provenance`
- optional `access_note`
- optional `failures[]`
- optional `pagination` (offset, limit, total, has_more)
- optional `verbose` (request timings, connector health snapshots)

### PDF text extraction
Most Dutch government "data" is text inside a PDF. Tools that reach a PDF resource extract its text layer instead of handing back a link only:
- `tweede_kamer_document_get` with `include_text: true` returns the text of a Kamerstuk PDF (`text_preview_source: "pdf_text_layer"`, plus page count), or of a Word (.docx) file
- `tenderned_aanbesteding_get` with `include_text: true` returns the text of the official tender notice PDF
- `wodc_document_get` reads the PDF of a WODC report when the repository's own text extraction (which stops after 100,000 characters) is missing or too short

Extraction is capped (`max_chars`, default 12 000) and fails typed rather than hard: a scan without OCR reports `no_text_layer`, an encrypted file `encrypted`, an HTML error page `not_a_pdf`.

### Shared geo primitive
Bbox-driven sources (BRON verkeersongevallen, ruimtelijke plannen, BRP gewaspercelen) accept a `gemeente` name and resolve it to an RD (EPSG:28992) bbox through one shared implementation (`src/utils/geo.ts`), with a single extent validation and a consistent `access_note` when a name cannot be resolved.

### Built-in resilience (zero-config)
No setup required — the following run automatically in-process:
- Per-connector circuit breaker (auto-disables after repeated failures, probes for recovery). A source whose primary endpoint is expected to fail over gives its fallback its own connector name, so a degraded primary cannot lock out the path that still works (see Luchtmeetnet).
- Per-connector concurrency limiter (default 3 in-flight, overflow queued with timeout)
- In-process HTTP response cache with hardcoded TTL per source category
- Per-connector health counters (exposed via `/health/sources` on the HTTP transports)

### Graceful error handling
Typed errors:
- `timeout`
- `http_error`
- `rate_limited`
- `malformed_response`
- `not_configured`
- `circuit_open`
- `invalid_input` (an argument was refused; `suggestion` says what is accepted)
- `unexpected`

This lets assistants respond meaningfully instead of failing hard.

### Structured output & debug modes
- `outputFormat`: `json` (default), `csv`, `geojson`, `markdown_table`
- `offset` / `limit`: pagination with metadata
- `dryRun`: shows planned API calls without executing them
- `verbose`: adds request timings, fallback steps, and connector health snapshots

Available on `nl_gov_ask` and major individual tools: `cbs_tables_search`, `cbs_observations`, `data_overheid_datasets_search`, `duo_datasets_search`, `tweede_kamer_documents`, `tweede_kamer_search`, `officiele_bekendmakingen_search`, `rijksoverheid_search`, `rijksbegroting_search`, `overheid_api_register_search`.

### CBS trend enrichment
- `cbs_observations` injects lightweight trend fields when the result shape clearly supports it:
  - `previous_period`
  - `previous_value`
  - `delta`
  - `delta_pct`
- This only activates when there is a single clear period dimension and one numeric measure, so it stays inert on ambiguous wide tables.

### Smart routing + temporal parsing
- `nl_gov_ask` routes by intent, and can run multi-source queries in parallel.
- Natural date expressions in NL/EN are currently parsed in `nl_gov_ask` and mapped to source filters (`vorige week`, `sinds 2020`, `between 2018 and 2022`, etc.). Vaguer phrases such as `deze week` or `onlangs` are not turned into a date filter; they are left out of the search terms and `access_note` says so.
- Organisation and policy questions ("Wat doet de Belastingdienst met de BTW?", "GGZ-beleid gemeente Utrecht") are answered from documents: the council records (ORI) of a named municipality, otherwise official publications, Tweede Kamer and Rijksoverheid in parallel. Case-law, API-register and budget questions keep their own routes.
- Each route searches the topic keywords of the question, not the sentence; the terms used are reported in `access_note`. A journal named in the question ("in de Staatscourant") becomes the Officiële Bekendmakingen `publicatieblad` filter.
- Temporal parsing is resolved server-side with a real reference timestamp, cross-platform via Node runtime APIs (Windows/macOS/Linux).
- Default timezone: `Europe/Amsterdam`.
- Override options for `nl_gov_ask`:
  - tool input: `timezone`
  - tool input: `reference_now`
  - environment: `NL_GOV_TIMEZONE`
  - config: `config/default.json` → `temporal.defaultTimeZone`

### Server instructions and tool search
At `initialize` the server sends MCP `instructions`: which sources it covers, to start with `nl_gov_ask` when the right source is unclear and then use that source's own tools for detail or full text, to cite the records' canonical URLs, how to tell an `error`, partial `failures` and an empty result apart, and which tools need a free API key. `nl_gov_ask` carries `_meta: { "anthropic/alwaysLoad": true }`: a client that defers tools behind a tool search (Claude Code) still loads this entry point upfront. Tool descriptions and the instructions stay within 2,048 characters, where Claude Code cuts them.

### Cross-reference linking
Post-processing adds `related_links[]` when records share key identifiers (e.g. `ECLI`, `BWBR`, municipality codes), and can enrich legal references with direct links to `wetten.overheid.nl`.

## Quick start

Requires **Node.js >= 22**.

```bash
npm ci
npm run build
npm run dev                    # start stdio server (for Claude Desktop / Claude Code)
npm run dev:sse                # SSE/HTTP server on port 3333
npm run dev:streamable-http    # Streamable HTTP server on port 3333
```

To try the tools from a terminal without an MCP client, use the separate command line client: `npm run cli -- ask "inwoners Utrecht"` (see [Command line client (nlgov)](#command-line-client-nlgov)).

To verify your setup:

```bash
npm run check        # type-check without emitting
npm test             # unit tests
npm run test:questions  # integration test suite (offline fixtures)
npm run test:live    # integration test suite (live API calls)
```

## Configuration

### Transport modes

Three transport modes are supported. All expose the same 96 tools.

#### stdio (Claude Desktop, Claude Code)

```bash
npm run dev     # development
npm run start   # production
```

#### SSE/HTTP (legacy MCP clients)

```bash
npm run dev:sse    # development
npm run start:sse  # production
```

| Endpoint | Description |
|----------|-------------|
| `GET /mcp` | SSE stream |
| `POST /messages?sessionId=...` | Message endpoint |
| `GET /health` | Server health check |
| `GET /health/sources` | Per-connector runtime health snapshot |

#### Streamable HTTP (Open WebUI and current MCP clients)

Open WebUI's native MCP support (v0.6.31 and later) speaks Streamable HTTP only. Add the server under Admin Panel > Settings > Integrations > External Tool Servers with type "MCP Streamable HTTP" and the URL including the path, e.g. `http://nl-gov-mcp:3333/mcp`.

```bash
npm run dev:streamable-http    # development
npm run start:streamable-http  # production
```

| Endpoint | Description |
|----------|-------------|
| `POST /mcp` | Initialize session + send messages |
| `GET /mcp` | Open SSE stream for server-initiated messages |
| `DELETE /mcp` | Terminate session |
| `GET /health` | Server health check |
| `GET /health/sources` | Per-connector runtime health snapshot |

The server negotiates MCP protocol versions 2024-10-07 up to 2025-11-25. Session management uses the `mcp-session-id` header. Replies to `POST /mcp` come as an SSE stream; set `NL_GOV_HTTP_JSON_RESPONSE=true` to get plain `application/json` replies instead.

Sessions are optional in the MCP spec. Some clients, gateways, proxies and load balancers do not pass the `mcp-session-id` header back, and then every request after `initialize` fails with `400 Server not initialized`. For those, set `NL_GOV_HTTP_STATELESS=true`: each `POST /mcp` is then served on its own, with or without a preceding `initialize` and without a session header, and `GET` and `DELETE /mcp` answer `405`. Nothing is lost, because this server keeps no per-session state. Each request builds its own server instance (about 15 MB, briefly), so `NL_GOV_HTTP_MAX_CONCURRENT` caps how many run at once; more get `503` with `Retry-After`.

#### Security for the HTTP transports

The SSE and Streamable HTTP transports have no authentication and listen on all interfaces by default, so Docker and network clients such as Open WebUI can reach them. For local use, bind to this machine only with `NL_GOV_HTTP_HOST=127.0.0.1`. When browsers can reach the server, set `NL_GOV_ALLOWED_ORIGINS` to the origins of your own clients so other websites cannot call it. A browser on the same machine can always reach a loopback server, and a website that points its own host name at `127.0.0.1` (DNS rebinding) sends requests the browser treats as same-origin. So a server bound to `127.0.0.1`, `::1` or `localhost` only accepts requests whose `Host` header is `localhost`, `127.0.0.1` or `[::1]` (any port), and answers others with `403`. On other bindings, set `NL_GOV_ALLOWED_HOSTS` to the host names your clients use to get the same check. A reverse proxy on the same machine that forwards the public host name (for example nginx with `proxy_set_header Host $host` in front of a server on `127.0.0.1`) gets that `403` too: add the public name to `NL_GOV_ALLOWED_HOSTS`, or let the proxy send `Host: localhost`. When the check is active, the server logs the allowed names once at startup, and the `403` reply names `NL_GOV_ALLOWED_HOSTS`. Idle sessions are closed after `NL_GOV_SESSION_TTL_MS` and the number of sessions is capped by `NL_GOV_MAX_SESSIONS`; malformed or oversized request bodies (limit 1 MB) get a JSON-RPC error. At startup the server logs a warning when it listens on all interfaces without an Origin allowlist. In stateless mode there is no session cap to bound the load, so put a reverse proxy with rate limiting (and authentication) in front of a server that a network can reach. `/health/sources` shows which upstream sources fail; set `NL_GOV_HTTP_SOURCE_HEALTH=false` to answer it with `404`.

#### Selecting transport via environment

Instead of CLI flags, you can set `MCP_TRANSPORT`:

```bash
MCP_TRANSPORT=sse node dist/src/index.js
MCP_TRANSPORT=streamable-http node dist/src/index.js
```

### Docker

```bash
docker build -f docker/Dockerfile -t nl-gov-mcp .
docker run --rm -p 3333:3333 \
  -e KNMI_API_KEY=your-key \
  -e OVERHEID_API_KEY=your-key \
  -e BAG_API_KEY=your-key \
  -e DSO_API_KEY=your-key \
  nl-gov-mcp
```

The image starts the SSE transport by default. For Open WebUI and other Streamable HTTP clients, override the command; `MCP_TRANSPORT` does not help here, because the `--sse` flag in the image wins over it:

```bash
docker run --rm -p 3333:3333 -e NL_GOV_HTTP_STATELESS=true \
  nl-gov-mcp node dist/src/index.js --streamable-http
```

The image health check calls `GET /health`, which answers in every HTTP mode. Orchestrators such as Amazon ECS ignore the image's `HEALTHCHECK`; give them the same command (`wget -q -O /dev/null http://127.0.0.1:3333/health || exit 1`) or point a load balancer at `/health`.

### Claude Desktop integration

Build the project, then add an entry to your Claude Desktop config.

- macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`
- Windows: `%APPDATA%\Claude\claude_desktop_config.json`

```json
{
  "mcpServers": {
    "nl-gov-mcp": {
      "command": "node",
      "args": ["/absolute/path/to/NL-GOV-MCP/dist/src/index.js"],
      "env": {
        "OVERHEID_API_KEY": "...",
        "KNMI_API_KEY": "...",
        "BAG_API_KEY": "...",
        "DSO_API_KEY": "...",
        "NL_GOV_TIMEZONE": "Europe/Amsterdam"
      }
    }
  }
}
```

Restart Claude Desktop after saving.

### Environment variables

| Variable | Default | Description |
|----------|---------|-------------|
| `NL_GOV_HTTP_PORT` | `3333` | HTTP port for the SSE and Streamable HTTP transports |
| `NL_GOV_HTTP_HOST` | all interfaces | Interface the HTTP transports bind to. Set `127.0.0.1` to accept connections from this machine only |
| `NL_GOV_ALLOWED_ORIGINS` | — | Comma-separated allowlist of browser origins (e.g. `http://localhost:8080`) for the HTTP transports. When set, a request whose `Origin` header is not on the list gets `403`; requests without an `Origin` header are allowed |
| `NL_GOV_ALLOWED_HOSTS` | — | Comma-separated host names (e.g. `mcp.example.org`) that the `Host` header may name, on any port. When set, other `Host` values get `403`. `localhost`, `127.0.0.1` and `[::1]` are always allowed. A server bound to `127.0.0.1`, `::1` or `localhost` checks `Host` even when this is unset (against DNS rebinding); on other bindings unset means no `Host` check |
| `NL_GOV_SESSION_TTL_MS` | `1800000` (30 min) | HTTP sessions with no request and no open stream for this long are closed |
| `NL_GOV_MAX_SESSIONS` | `100` | Most concurrent HTTP sessions per transport. When full, the slots are shared fairly between network addresses: a new session closes the least recently used session (idle before open) of its own address when that address holds the most sessions, else one of the address holding the most when that address holds more than the new client would, else its own or another address's idle session. An open session is never closed for a client that already holds as many sessions or more; when nothing qualifies the new session gets `503` with `Retry-After`. Behind a reverse proxy all clients share the proxy's address, and the least recently used session is closed. Each session holds roughly 14 MB, so lower this on small containers |
| `NL_GOV_HTTP_STATELESS` | `false` | `true` serves Streamable HTTP without sessions: no `mcp-session-id`, every `POST /mcp` stands alone, `GET`/`DELETE /mcp` answer `405`. For clients, gateways and proxies that drop the session header |
| `NL_GOV_HTTP_JSON_RESPONSE` | `false` | `true` answers Streamable HTTP POSTs with `application/json` instead of an SSE stream, with or without sessions |
| `NL_GOV_HTTP_MAX_CONCURRENT` | `50` | Most requests served at once in stateless mode (each takes about 15 MB while it runs); more get `503` with `Retry-After` |
| `NL_GOV_HTTP_SOURCE_HEALTH` | `true` | `false` answers `GET /health/sources` with `404`; `/health` stays |
| `NL_GOV_TIMEZONE` | `Europe/Amsterdam` | Default timezone used by `nl_gov_ask` for natural date parsing |
| `KNMI_API_KEY` | — | Required for KNMI weather tools ([get a free token](https://developer.dataplatform.knmi.nl/open-data-api#token)). The anonymous key KNMI publishes is shared by everyone and soon hits its rate limit (429); a registered key of your own avoids that. |
| `OVERHEID_API_KEY` | — | Required for API register tool ([request a key](https://apis.developer.overheid.nl/apis/key-aanvragen)) |
| `BAG_API_KEY` | — | Required for authoritative per-address detail via `bag_address_detail` (Kadaster Individuele Bevragingen REST). Without it the tool returns Locatieserver-only (`data_kwaliteit: "lookup_only"`). ([request access](https://www.kadaster.nl/zakelijk/producten/adressen-en-gebouwen/bag-api-individuele-bevragingen)) |
| `DSO_API_KEY` | — | Required for `dso_omgevingsdocumenten_search` and `dso_omgevingsdocument_tekst` (DSO Omgevingsdocumenten Presenteren API v8), and for the DSO route of `nl_gov_ask`. Without it, or with characters an HTTP header cannot hold (the key is then not sent), the tools return `not_configured` and `nl_gov_ask` routes Omgevingswet questions as before. ([request access](https://developer.omgevingswet.overheid.nl/formulieren/api-key-aanvragen-0/)) |
| `NED_API_KEY` | — | Required for `ned_energie_search` (Nationaal Energie Dashboard). Without it the tool returns `not_configured`. ([request a free key](https://ned.nl/nl/api)) |
| `EP_ONLINE_API_KEY` | — | Required for `ep_online_energielabel` (RVO EP-Online energielabels). Without it the tool returns `not_configured`. ([request access](https://www.ep-online.nl/)) |
| `NS_API_KEY` | — | Required for `ns_reisinformatie` (NS Reisinformatie API). Subscribe to the **"Ns-App"** product (free external tier ~300 req/5 min) — NOT the deprecated "Public-Travel-Information" product. Without it the tool returns `not_configured`. ([get a free key](https://apiportal.ns.nl/)) |
| `DNB_API_KEY` | — | Required for `dnb_statistics_search` (DNB Statistics API, gateway `api.dnb.nl`). Subscribe to the free **"Public"** product on the portal and generate the key (self-service). Without it the tool returns `not_configured` for data; its catalogue search (no `dataset`) works without a key. ([get a free key](https://api.portal.dnb.nl)) |
| `GEHOORD_KEY` | — | Required for `gehoord_debatten_search`, `gehoord_debatten_list` and `gehoord_debat_get` (Gehoord.de debate transcripts), and for the Gehoord.de steps of `nl_gov_ask`. Sent as `Authorization: Bearer <key>`; the API allows 120 requests a minute. Keys are given on request by the maker of Gehoord.de. Without it the tools return `not_configured` and `nl_gov_ask` routes debate questions as before. ([gehoord.de](https://gehoord.de)) |
| `LIDO_USERNAME` / `LIDO_PASSWORD` | — | Optional LiDO account for LiDO's non-public services, used by `lido_verwijzingen_lijst` (`get-links`). LiDO does not enforce it today, so the tool works without it. When both are set they are sent as HTTP Basic auth on `get-links` only. ([request via the LiDO feedback page](https://linkeddata.overheid.nl)) |
| `MCP_TRANSPORT` | `stdio` | Transport mode: `stdio`, `sse`, or `streamable-http` (alternative to CLI flags) |
| `LOG_LEVEL` | `info` | Pino log level (`debug`, `info`, `warn`, `error`, `silent`) |

### Running behind a proxy

Node's built-in `fetch` — which every connector uses — **ignores `HTTP_PROXY` / `HTTPS_PROXY`**. On a network that only allows outbound traffic through a proxy, requests therefore go out directly and individual sources start failing with confusing statuses (403, 406, timeouts) while `curl` to the same URL from the same machine succeeds, because curl *does* honour those variables.

Start the server with Node's proxy support enabled:

```bash
NODE_USE_ENV_PROXY=1 HTTPS_PROXY=http://proxy.internal:3128 npm run start
```

Node ≥ 22 prints an "experimental" warning for this flag; it works. Symptom to recognise: some sources work and others do not, with no pattern in the code — that is an egress problem, not a connector problem.

## Command line client (nlgov)

`nlgov` is a separate command-line client that ships in the same package as the server. It is **not part of the MCP server**: the server works exactly the same without it, and MCP clients such as Claude, ChatGPT or Copilot Studio do not use it. It is for people and AI agents that work in a terminal and want the same tools without setting up an MCP client.

Under the hood it is a thin MCP client and holds no tool logic of its own. By default it starts the server inside its own process (no server to run, no port) with your own keys from the environment or `./.env`; with `--url` or a profile it talks to a running NL-GOV-MCP over Streamable HTTP, such as a hosted endpoint.

It runs on **macOS, Windows and Linux** with Node.js 22 or later; CI tests it on Linux and Windows, macOS is tested by hand.

```bash
npm i -g nl-gov-mcp             # installs the nlgov command; run it again to update
npx -p nl-gov-mcp nlgov tools   # or without installing
npm run cli -- tools            # from a clone
```

On Windows, an `EPERM` error from `npm i -g` means npm's global folder is under `C:\Program Files`, which needs administrator rights. Either run that one command in a terminal opened as administrator, or point npm at a folder of your own once with `npm config set prefix "%APPDATA%\npm"` (that folder is on the PATH by default).

`nlgov` on its own, in a terminal, opens with a welcome screen: the NL-GOV-MCP building on its app-icon tile, "by WAINUT.ai", the version and where the tools run. In an interactive terminal it plays once, in under a second (the building rises from its base, the blue dot lights, the lines appear); not in CI, not under a coding agent (Claude Code, Codex and the like) and not with `NLGOV_NO_ANIMATION=1`. Piped, or with `--help`, it prints the plain help. Colours follow `NO_COLOR` and `FORCE_COLOR`; without colour the building is drawn in text, and a terminal narrower than 79 columns gets the text without it.

| Command | What it does |
|---------|--------------|
| `nlgov ask <question...> [--top N] [--dry-run] [--format json\|csv\|markdown_table]` | Runs `nl_gov_ask`, which picks the source |
| `nlgov tools [filter]` | One line per tool: name and first sentence; the filter matches name or description |
| `nlgov help [<tool>\|<command>]` | A tool's description, parameters (flag, type, required, default, allowed values) and an example call |
| `nlgov call <tool> [--<param> <value> ...] [--args <json> \| --args -]` | Calls any tool; flags map to its parameters (`--dry-run` for `dryRun`, `--reference-now` for `reference_now`) |
| `nlgov status` | Target, auth mode, server version, tool count; locally also the names (never values) of the key variables that are set |
| `nlgov login` / `nlgov logout [--profile <name>]` | Browser sign-in (OAuth with PKCE and a loopback redirect) for a profile, or delete the stored sign-in |
| `nlgov profile list \| add <name> --url <url> [--auth oauth\|key\|none] [--key-env VAR] \| remove <name>` | Saved remote servers |

```bash
nlgov ask "inwoners Utrecht"
nlgov tools rechtspraak
nlgov help cbs_tables_search
nlgov call nl_gov_ask --question "inwoners Utrecht" --dry-run
nlgov call cbs_observations --args '{"tableId":"03759ned","top":5}'
nlgov --url https://mcp.example.org/api/mcp tools    # a remote server
```

Global options: `--url`, `--profile`, `--key` (can end up in shell history; prefer `NLGOV_MCP_KEY`), `--dotenv <path>` (load this file instead of `./.env`), `--timeout <seconds>` (per request, default 120), `--json`, `--quiet`, `--verbose`, `--version`, `--help`. After `call <tool>` every flag is a tool parameter except `--json`, `--quiet`, `--timeout` and `--help`, so put `--url`, `--profile` and `--key` before the tool name. Values are converted by the tool's schema: numbers, `--flag` / `--flag=false` / `--no-flag` for booleans, a repeated flag or a JSON array for arrays, JSON for objects; allowed values are checked before the call, and an unknown flag names the closest parameters. In Windows PowerShell 5.1 the inner double quotes of a JSON argument get lost; pipe the JSON instead (`'{"question":"huurrecht"}' | nlgov call nl_gov_ask --args -`) or escape them as `\"`.

**Target**: the first match wins. Nothing goes remote unless one of the first four says so.

| Order | Set by | Server | Auth |
|-------|--------|--------|------|
| 1 | `--url <url>` | that URL (`--url` with `--profile` is an error) | key from `--key` or `NLGOV_MCP_KEY` if set, else none |
| 2 | `--profile <name>` | the profile's URL | the profile's: `oauth`, `key` (from `--key-env`, else `NLGOV_MCP_KEY`) or `none` |
| 3 | `NLGOV_MCP_URL` | that URL | `NLGOV_MCP_KEY` if set |
| 4 | `NLGOV_PROFILE` | the profile's URL | as 2 |
| 5 | nothing set | local, in-process | your own source keys (`DSO_API_KEY`, ...) |

`./.env` only supplies source keys for local mode: its `NLGOV_*` entries are ignored (with a note on stderr), so a `.env` in a cloned repo or an agent's workspace cannot send your keys to another server. Set them in the environment, or load a file you trust with `--dotenv <path>`.

A key goes in the `x-api-key` header. A key or sign-in token is only sent over https, or over plain http to `127.0.0.1`, `localhost` or `[::1]`; otherwise nlgov refuses (exit 2), and it does not follow redirects while sending one. Keys and tokens are never printed, also not with `--verbose` or in errors. For an OAuth profile, `nlgov login` opens the browser and prints the sign-in URL too, for when no browser opens; other commands use the stored tokens, refresh them when they expire and never open a browser: when a new sign-in is needed they exit 3 with `run nlgov login --profile <name>`.

| Variable | Description |
|----------|-------------|
| `NLGOV_MCP_URL` | Remote server when no `--url` or `--profile` is given |
| `NLGOV_MCP_KEY` | Key for `--url` and `NLGOV_MCP_URL`, and for `key` profiles without `--key-env` |
| `NLGOV_PROFILE` | Profile when nothing else names a target; also the default for `login` and `logout` |
| `NLGOV_NO_ANIMATION` | `1` shows the welcome screen without its animation |
| `NLGOV_CONFIG_DIR` | Where `config.json` (profiles) and `auth/<profile>.json` (sign-ins) are kept. Default `%APPDATA%\nl-gov-mcp` on Windows, else `$XDG_CONFIG_HOME/nl-gov-mcp` or `~/.config/nl-gov-mcp`; files are written atomically with mode 0600 |

**Output**: stdout carries only the result (the tool's own text, or with `--json` its structured content), so it can be piped. Commands that talk to a server print one provenance line on stderr, e.g. `source: local (nl-gov-mcp 0.1.0)` or `source: https://mcp.example.org/api/mcp (nl-gov-mcp 0.1.0, profile team, oauth)`; `--quiet` hides it.

**Exit codes**: `0` ok, `1` the tool returned an error (its text on stderr), `2` usage error (unknown flag or tool, bad value, missing parameter, refused target), `3` connection, sign-in or server error (a 401 says which key or sign-in is needed, a 404 that the endpoint is not there or switched off, a network failure names the host).

**For AI agents**: `nlgov tools <word>` → `nlgov help <tool>` → `nlgov call <tool> --param value` loads only the tools an agent needs into its context, instead of every tool schema at once. `--json` and the exit codes are stable to branch on.

## Source-specific details

### Tweede Kamer document retrieval

- `tweede_kamer_documents` stays lean and returns search/discovery metadata.
- `tweede_kamer_document_get` can optionally:
  - resolve the underlying resource URL / file metadata
  - include a capped text preview for text-like resources
  - extract the text layer of PDF resources (`include_text: true`), reported as `text_preview_source: "pdf_text_layer"` with `resource_pages`
- `nl_gov_ask` may automatically deepen the top Tweede Kamer match when the user explicitly asks for content/summary rather than only discovery.
- Keyword search in `tweede_kamer_documents`, `tweede_kamer_search` and `tweede_kamer_votes` requires every keyword (AND) and looks in titles and subjects, not the full text. Keywords of up to three characters and "quoted phrases" match as whole words; longer keywords also match inside longer words. `tweede_kamer_documents` reports the real number of matches in `pagination.total`.
- `tweede_kamer_debatten` searches what was said in debates: the verslagen in the Gegevensmagazijn, one record per spreekbeurt or interruptie. The API has no full-text search, so a call reads the verslagen of at most 20 vergaderingen in the period (default the last 7 days), newest first; `vergadering_offset` continues and `access_note` says how many there are. A verslag appears the same day, uncorrected; the official record is the Handelingen. `nl_gov_ask` sends questions about what was said in a debate ("Wat zei de VVD in het debat over stikstof?") to it first, and to its other routes when it finds nothing.
- With `GEHOORD_KEY`, the `gehoord_*` tools add what the verslagen lack: a real full-text index over all debates since 31 March 2026 (`gehoord_debatten_search`; with `match` `alle` (default: every word, any order), `een` (any one) or `woordgroep` (one literal phrase), a "quoted phrase" and -word in the query; Gehoord filters `kamer`, `fractie`, `debat_id`, a `spreker` persoon-id and the vergaderdag itself, and this server filters a `spreker` name over a bounded number of hits, said in `access_note`), debates that are still running (`gehoord_debatten_list` with `status: live`), the Eerste Kamer, and a link to the moment in the video (`gehoord.de/beraadslagingen/{debat}?segment={fragment}`; the official Kamer page is in `data.debat_url`). `gehoord_debat_get` reads one debate with its speakers, or the fragments around one hit (`segment_id`). Every record keeps the speaker's `persoon_id` (the TK Persoon GUID, as in the VLOS verslag; for a senator the Eerste Kamer's own stable person id, with `persoon_url`) and the UTC `start_time`/`end_time`. `gehoord_debatten_list` also shows scheduled and cancelled debates. By default (`koppeling: officieel`) every Tweede Kamer hit is linked to its fragment in the official verslag (same `persoon_id`, largest overlap in time): such a record has `source_name` `tweedekamer`, the verslag's text, speaker and link, and `data.koppeling.status` `officieel`; the other hits keep the transcript and a status saying why (no verslag yet, none expected, Eerste Kamer, not linked). The transcript is an automatic transcript without human correction: for finding, not for quoting (quote from the Handelingen or the verslagen). In a live debate speakers and boundaries can still change; vragenuur and big debates may have condensed, non-literal subtitles; Eerste Kamer text has no capitals or punctuation. In `nl_gov_ask` (with the key) questions about debates now or today and about the Eerste Kamer go to Gehoord.de, and a debate question the verslagen do not answer is searched there as well.

### ORI council document text

ORI moved to the OpenBesluitvorming platform (`https://openraadsinformatie.nl/api/search` and `/api/entities/{id}`); the old Elasticsearch API at `api.openraadsinformatie.nl/v1/elastic` is gone. `ori_search` shows a short passage per record; every word must occur and "quotes" make a phrase (OR, NOT, -term and prefix* are taken out and reported). `ori_document_get` reads one record by the `entity_id` from an `ori_search` record (`data.id`). A document returns ORI's own extraction as Markdown, one text without page numbers; `zoekterm` returns only the passages with the term (case and accents ignored), and `max_chars` (default 12,000, max 50,000) caps the text, with `next_offset` to continue (`offset`). `pagina` is no longer applied and says so. A meeting returns its agenda with the documents per item and its motions; a motion its outcome and the votes per party. A document ORI extracted no text from (a scan) says so and links the file, which remains the source.

### Rechtspraak details

`rechtspraak_search_ecli` mirrors the official frontend search backend (`/api/zoek`) instead of the legacy open-data feed.

Uses structured parameters instead of natural-language parsing:
- `sort`: `relevance` (default), `date_newest` (publication date desc), `ruling_newest` (ruling date desc)
- `date_filter`: `week`, `month`, `year`, `last_year` (maps to Rechtspraak facet filters)

The LLM interprets user intent and maps it to these parameters. A lightweight server-side query rewriter strips residual question framing as a safety net.

Responses include facet-driven context in `access_note` when filters are applied. For the text of a ruling, pass its ECLI to `rechtspraak_uitspraak_get` (below).

### Law text and rulings (BWB, Rechtspraak)

Two tools read the legal text itself instead of a link to it:

- `wetten_bwb_tekst` reads a national law or regulation as it was geldig on a day (`peildatum`, default today in the Netherlands): one artikel, lid or onderdeel (`artikel: "3:4"`, `"3:4 lid 2"`, `"6:162 lid 2 sub b"`), the artikelen that contain every word of a `zoekterm`, or the table of contents with the beginning of the text. Name the regeling by `bwb_id` (`BWBR0005537`) or `wet`: a title or official afkorting (`Awb`, `Sr`, `Gemeentewet`, `BW boek 6`, or `BW` with `artikel: "6:162"`). An ambiguous `wet` (`Ow`), or one that only matches words of titles, returns candidates to choose from by `bwb_id`, never a guess. Each artikel comes with its status (geldend, vervallen, nog niet in werking), the date its text took effect, the publication that last changed it and a deep link on wetten.overheid.nl. An unknown law or id, a day without a geldige version or a missing artikel is an answer without records: `access_note` says why, with suggestions (`'3.4'` never silently becomes `'3:4'`), and `provenance.query_params.niet_gevonden` names what was missing (`wet`, `bwb_id`, `versie` or `artikel`). An upstream failure is a typed error such as `http_error` or `malformed_response` (a download that is not a BWB toestand is rejected and never cached); invalid input stays an error. Shortened text is always marked. The text is the consolidated text from the KOOP BWB repository; only the publication in Staatsblad or Staatscourant is authentic.
- `wetten_bwb_search` now returns one record per regeling: the version (toestand) geldig today, or on an optional `peildatum`, with `geldig_vanaf`/`geldig_tot` (that version's validity), `versie_url`, `xml_url` and `metadata_gewijzigd` (the last change of the BWB metadata record, not of the law; `date` holds the same value for older clients). The regeling whose title is exactly the query comes first (the SRU does not rank); `query` is at most 500 characters. A regeling without a version geldig that day (repealed, or not yet in force) is left out; when the query is exactly its title, `access_note` names it and points to a `peildatum` inside its period.
- `rechtspraak_uitspraak_get` reads one ruling or Advocaat-Generaal conclusie by ECLI from Rechtspraak's open data service (`data.rechtspraak.nl`): metadata (instantie, dates, zaaknummer, rechtsgebied, procedure), relations to other instances, inhoudsindicatie, a table of contents and text. `onderdeel` is `overzicht` (default, with the beslissing), `beslissing`, `overwegingen` or `volledig`; `sectie` reads one section or numbered paragraph (`"4.3"`, `"r.o. 4.3"`, `"beoordeling"`); `zoekterm` returns only the paragraphs with every word. `access_note` says how the beslissing or overwegingen were found and when text was cut at `max_chars`. A ruling registered without published text has `tekst_gepubliceerd: false`; a tuchtrecht ruling links to tuchtrecht.overheid.nl. An unknown ECLI is an empty result that says so, not an error.

### EUR-Lex and LiDO details

`eurlex_search`, `eurlex_document` and `eurlex_nl_omzetting` query the keyless CELLAR SPARQL endpoint of the EU Publications Office. `id` accepts a CELEX number (`32016R0679`) or a citation (`Verordening (EU) 2016/679`, `Richtlijn 95/46/EG`); invalid input is rejected before any request. Search matches title words only. `eurlex_search` also takes a document number (`2016/679`) and returns that act first; regulations before 2015 are read number/year, so `Verordening (EG) 1998/2006` (also without `nr.`) is 32006R1998. Only the electronic Official Journal of the EU is authentic; EUR-Lex content may be reused with attribution. `nl_gov_ask` routes a CELEX number or EU citation (and explicit terms such as "EU-richtlijn", "EUR-Lex") to these tools before the Officiële Bekendmakingen route.

`lido_verwijzingen` returns how often a ruling, law (article), EU act or Staatsblad/Staatscourant publication is referenced in LiDO, per document type, plus a link to the full list on the LiDO portal. It uses only the services LiDO documents as public (`get-id`, `get-aantal-per-informatietype`); LiDO data is CC0.

`lido_verwijzingen_lijst` returns that list itself: per linked document its title, type, direction (`uitgaand`: the item cites it, `inkomend`: it cites the item, `beide`), link labels and source URL. It pages upstream (`offset`/`limit`, at most 100 per call) and can filter on a LiDO document type (`type: "Wet"`, `"Jurisprudentie"`, ...), which is validated strictly before it goes into LiDO's filter. `total` counts references, as in `lido_verwijzingen`; a document linked more than once is listed once per page. The tool uses LiDO's `get-links` service, which LiDO lists under its non-public services but currently serves without login. If LiDO starts requiring an account, set `LIDO_USERNAME`/`LIDO_PASSWORD`; a 401/403 yields an error that names those variables.

**Tuchtrecht is a separate source.** Disciplinary rulings against doctors, lawyers, notaries, accountants, vets and bailiffs are published on `tuchtrecht.overheid.nl`, not on Rechtspraak.nl. Use `tuchtrecht_search` for those; `nl_gov_ask` routes disciplinary questions there before it considers Rechtspraak.

### Subsidies and funding calls (RVO, NWO/ZonMw, EU)

Which subsidies, schemes and calls exist or are open, from three official, open sources. The legal text of a regeling is in `cvdr_search` (municipalities, provinces, water boards), `officiele_bekendmakingen_search`, `wetten_bwb_tekst` and `eurlex_search`. A status, deadline or amount the source does not give is left out and said so, never guessed.

- `rvo_subsidies_search` searches every page of rvo.nl's section Subsidies en financiering (about 1,370, closed and historical regelingen and sub-pages included). RVO's open data API has no search, so the catalogue is read whole and searched in-process (all words, also inside compounds); filters `doelgroep`, `onderwerp`, `sector`, `land`, `changed_since`, `main_pages_only`. Status, application period and budget are not in the open data: they are read from each shown result's public page (at most 10, within 10 s) exactly as RVO shows them, with a note where label and dates disagree. `status` filters on them (at most 40 pages per call). `rvo_subsidie_get` reads one regeling in full, with sections, legal references and downloads.
- `nl_onderzoek_calls_search` reads the call overviews of nwo.nl and zonmw.nl (no API): status (`actueel` by default: open or opening soon), budget (NWO), start and deadline (ZonMw). `nl_onderzoek_call_get` gives one call's dates, budget, documents and text. nwo.nl asks for a 3-second crawl delay and renders slowly, so a search reads at most 3 NWO pages; zonmw.nl asks for 4 seconds. Both delays are kept: requests to one site start at least that far apart. DUS-I is not covered: its site gives no status per regeling.
- `eu_funding_search` searches the EU Funding & Tenders Portal (open search API, no account): calls for proposals, cascade funding and EuropeAid calls, with every deadline, the next one, and the budget per topic (`budget_scope` says what it covers). Keywords must be English. The portal index keeps outdated copies of many topics with their old status; calls without a deadline left are hidden by default and counted. `eu_funding_get` gives a topic's description, conditions, budget lines, call budget and cascade calls.
- `nl_gov_ask` routes subsidy questions to these tools ("Welke subsidies zijn er voor waterstof?" to RVO, "open EU calls voor zorginnovatie" to the EU portal with English keywords, "NWO call ... deadline" to NWO with the closing dates read from the call pages); a question naming a gemeente or provincie as funder keeps the document routes (CVDR holds their regelingen).

### Research and audit publications (WODC, Rekenkamer, SCP)

- `wodc_search` searches the WODC Repository (`repository.wodc.nl`, a DSpace repository with an open REST API): the research reports of the Wetenschappelijk Onderzoek- en Datacentrum since 1974. Keywords are searched in the metadata and in the full text, all words required; `"quoted phrases"`, `OR` and `-word` work. Filters: `date_from`/`date_to` (YYYY, YYYY-MM or YYYY-MM-DD), `series` (`Cahier`, `WODC Rapport`, `Factsheet`, or one number such as `Cahier 2026-12`), `project` and `author`; `sort` is `relevance`, `newest` or `oldest`. At most 100 per call, paged upstream; a page of 100 takes the repository seconds.
- `wodc_document_get` takes the uuid or handle URL from `wodc_search` and returns the full metadata, the item's files (rapport, samenvatting, summary, aanbiedingsbrief, ...) and the text: the repository's own extraction (which stops after 100,000 characters), or the PDF itself when that is missing or too short (`text_source: "auto"`, up to 200,000 characters). `zoekterm` returns the passages around the term (at most 20), `bestand` picks another file, `max_chars: 0` gives metadata and files only. Truncation is always stated. The WODC website is CC0; the reports carry no licence, so none is claimed for them.
- `rekenkamer_publicaties_search` and `scp_publicaties_search` search the publications of the Algemene Rekenkamer (rekenkamer.nl) and the Sociaal en Cultureel Planbureau (scp.nl). Both sites run on the same platform as Rijksoverheid.nl, which does not index them, and answer the same RSS search on their own host. The limits are the platform's: at most 20 results per query, ranked by relevance, no pagination, title and teaser only (the report is on the publication page); when the feed is full the real number of matches is unknown and `total` is left empty. Without `query` they list the newest publications, so `date_from` alone answers "what did they publish recently"; `date_from`/`date_to` filter server-side before the 20-cap. Each site has its own connector, so a failing site does not open the circuit of another.

### TenderNed details

`tenderned_aanbestedingen_search` sends only parameters that are verified to filter server-side (`search`, `typeOpdracht`, `procedure`, `publicatieDatumVanaf`, `publicatieDatumTot`, `aanbestedendeDienstId`, `sort`, `page`, `size`). The upstream silently ignores unknown parameters, so an unsupported filter would look applied while returning everything — hence the deliberately small parameter surface. `opdrachtgever` is resolved to `aanbestedendeDienstId` through TenderNed's register of contracting authorities; `sort` is `relevance` or `date_newest`. `offset`/`page` are translated to upstream pages of at most 100, up to the 10,000-result cap. `tenderned_aanbesteding_get` adds the winners, award values and contract dates of award notices.

For a market consultation (MAC) the closing date comes from the notice itself ('Termijn ontvangst antwoorden', read from the notice's HTML rendering, else its PDF text, of the latest rectification when there is one), not from TenderNed's separately entered `sluitingsDatumMarktconsultatie`, which often differs, mostly later (checked 11 Oct 2026: in 24 of the 40 newest consultations, 19 of them later). `sluitings_datum_bron` is then `aankondiging`, TenderNed's field is kept in `sluitings_datum_oorspronkelijk`, `sluitings_datum_opmerking` explains a conflict, and `sluitings_datum_gecontroleerd` is `true` only when the notice confirmed the date. The search tool rechecks recent consultations the same way, within its existing caps.

### DSO Omgevingsdocumenten details

Both DSO tools use the DSO Omgevingsdocumenten Presenteren API v8 and need `DSO_API_KEY`; see `docs/TOOLS.md` for every parameter and `docs/SOURCES.md` for the requests.

- `dso_omgevingsdocumenten_search` works at document level: it finds which documents apply at a point, not which articles (an article can have a smaller werkingsgebied). `locatie` is geocoded with the PDOK Locatieserver to one RD point, within the place the input names; an unknown or ambiguous address is an error, and a fallback to the centre of a street or place, or to another street than the one named, is stated in `access_note`. `summary` counts the documents at that point per bestuurslaag. `bevoegdGezag` is the body that adopted a document (code or name, "Utrecht" is the gemeente, "Limburg" the provincie); `provincie` is an area, the provincie and all its gemeenten. `geldigOp` sends `geldigOp` and `inWerkingOp`, so a past date gives the versions in force that day. `eindGeldigheid` is exclusive: a version holds through `versieGeldigTotEnMet`, the day before. Two Rijk records at every location are no rule document (the Omgevingswet is only a pointer, the Aansluitdocument Rijk a technical record) and are marked so. With `documentType: "omgevingsplan"`, `access_note` names the voorbeschermingsregels that are temporarily part of the plan. A search that takes longer than 45 s returns a `timeout` error.
- `soort: "ontwerpregelingen"` and `alleen_ter_inzage` return drafts with their inzagetermijn and the publication of the ontwerpbesluit (`bekendmakingId`, `bekendmakingUrl`), which is leading for the exact termijn and how to respond. About a third of recent drafts have no inzagetermijn in the DSO: their `terInzage` is `null`, `eindeInzagetermijnSchatting` estimates the end, and those announced in the last 56 days are marked `mogelijkTerInzage`. A draft omgevingsplan whose title names no subject gets the publication's title as `onderwerp`.
- `dso_omgevingsdocument_tekst` returns the rule text of one document as plain text, by `zoekterm`, by `onderdeel` (article, lid, chapter, eId) or as the beginning with a table of contents. A `zoekterm` also searches the voorbeschermingsregels that are a tijdelijk deel of an omgevingsplan, and every hit gets at least its heading and the passage with the term. A draft reads as the regeling would after the change; `weergave: "wijzigingen"` shows only what it changes, with added and deleted text marked. Parts from the toelichting are labelled as such. For the Omgevingswet the DSO holds only a pointer; the tool links wetten.overheid.nl instead.
- `nl_gov_ask` sends Omgevingswet questions ("Welke regels gelden op <adres>?", "Mag ik een dakkapel plaatsen op <adres>?", "Welke ontwerpen liggen ter inzage in de provincie Utrecht?", "omgevingsplan Utrecht") to the DSO first and waits at most 20 s. Detection is precision-first: questions about permits, procedures, money, the council, parliament, publications, case law, the law itself or the other sources keep their other routes.

### DUO per-school data

`duo_schools` and `duo_exam_results` query the CKAN **datastore** (the rows), not the dataset catalogue:
- `duo_schools` returns individual schools/institutions per sector (`po`, `vo`, `mbo`, `ho`) with address, BRIN/instellingscode, denomination and website. `municipality`, `place` and `postcode` filter exactly (case-insensitive input); `name` is a free-text search.
- `duo_exam_results` returns pass rates and average exam marks per school location, filterable by year, municipality and education type, with `sortByScore` for "which school scores best". Coverage: school years 2013–2017 — the last per-location exam dataset DUO publishes machine-readably; a year outside that range returns 0 records with an explanation in `access_note` rather than a validation error.

### Elections (Kiesraad)

`verkiezingsuitslagen_search` accepts an election code (`TK20251029`), an election kind (`TK`, `gemeenteraad`, `Europees Parlement`) or nothing at all (most recent election). `gebied` drills down to a province or municipality; unknown areas fall back to the national result with an explanatory `access_note`. Use `list_elections: true` for the available elections.

## Documentation

See:
- `docs/ARCHITECTURE.md` — technical internals, layer diagram, request lifecycle, resilience stack
- `docs/SOURCES.md` — endpoint details per connector
- `docs/TOOLS.md` — full tool catalog with behavior notes
- `docs/BACKLOG-SOURCES.md` — planned integrations and sources checked but not built
- [Command line client (nlgov)](#command-line-client-nlgov) — the separate `nlgov` command for terminals and AI agents

## Contributing

PRs are welcome — bug fixes, new source connectors, or improvements to existing ones.

See **[CONTRIBUTING.md](CONTRIBUTING.md)** for setup, workflow, and a step-by-step guide for adding a new source connector.

## License

This project is licensed under the [Apache License 2.0](LICENSE). See [NOTICE](NOTICE) for required attribution.

**WAINUT** and **NL-GOV-MCP** are trademarks of WAINUT B.V. The Apache License 2.0 does not grant permission to use these names, trademarks, or branding to imply endorsement of derivative works. Forks and derivative works must retain the [NOTICE](NOTICE) file as required by the license.

---

<a href="https://glama.ai/mcp/servers/WAINUTAI/NL-GOV-MCP">
  <img width="380" height="200" src="https://glama.ai/mcp/servers/WAINUTAI/NL-GOV-MCP/badge" alt="NL-GOV-MCP MCP server on Glama" />
</a>

**About WAINUT.** WAINUT B.V. is a Dutch AI company from Capelle aan den IJssel, near Rotterdam. We help organizations in the Netherlands adopt AI and use it every day, with AI training, AI consulting and AI talent from one team. We also build open tools: NL-GOV-MCP and the Dutch language model [Walnoot 8B](https://www.wainut.ai/walnoot).

More about NL-GOV-MCP: [www.wainut.ai/nl-gov-mcp](https://www.wainut.ai/nl-gov-mcp)