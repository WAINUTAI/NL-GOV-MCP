# Sources

## data.overheid.nl
- CKAN action API
- endpoints: `package_search`, `package_show`, `organization_list`; themes come from the beleidsagenda waardelijst `https://waardelijsten.dcat-ap-donl.nl/overheid_taxonomiebeleidsagenda.json` (CKAN groups are empty)
- Filters of `data_overheid_datasets_search` go in `fq`. `organization:<slug>`: the CKAN `organization` field holds the slug (`name`, e.g. `data-utrecht-nl`). A title that `data_overheid_organizations` returns (e.g. "Gemeente Utrecht") is looked up in `organization_list` and becomes its slug, or `organization:(a OR b)` when several organizations share the title. `theme:"<URI>"`: a dataset's `theme` field holds URIs of the waardelijst (e.g. `http://standaarden.overheid.nl/owms/terms/Verkeer_(thema)`). A Dutch or English label from `data_overheid_themes` becomes its URI, and a URI is used as is. The filter matches that theme, not its sub-themes. Unknown values are sent as given, quoted.

## CBS
- Primary: `https://datasets.cbs.nl/odata/v1/CBS`
- Fallback: `https://opendata.cbs.nl/ODataApi/OData`; the v3 table catalogue is `https://opendata.cbs.nl/ODataCatalog/Tables`
- Second fallback: `data.overheid.nl` (organization `centraal-bureau-voor-de-statistiek`; without that filter only datasets CBS published are kept)
- Table links: `https://opendata.cbs.nl/#/CBS/nl/dataset/<id>` (StatLine page of the table)
- Population route of `nl_gov_ask`: table `03759ned` (bevolking op 1 januari), `RegioS` GM (gemeenten, also former ones), PV (provincies) and NL01 (Nederland); the NL01 row gives the table's newest year

## Tweede Kamer
- `https://gegevensmagazijn.tweedekamer.nl/OData/v5` (API version v5 since November 2026; the Kamer announced that v4/2.0 would stop returning results from 1 October 2026, though it still answered in early November). v5 renamed many fields (`Document.Nummer`, `Zaak.Datum`, `Stemming.Naam`/`FractieNaam`, `Besluit.Soort`/`Tekst`, `Vergadering.Nummer`/`Eindtijd`, ...) and dropped some (`Zaak.Status`, `Document.DatumRegistratie`, the `Sid*` fields, ...). An old field name in a `$filter`, `$select` or `$orderby` gets HTTP 400; in a response it is simply missing, so the code reads only v5 names. `tweede_kamer_search` translates old names in a caller's `filter`/`orderby` (also behind a path such as `Besluit/Opmerking`, and a v4 number for `Document.Kamer`, now text: `Kamer eq 2` becomes `Kamer eq 'Tweede Kamer'`) and names a dropped field in an explicit error
- every list sets its own `$orderby` with `Id` (or a number) as the last key: the service's default order is not part of its contract
- entities used: `Document`, `Zaak`, `Besluit`, `Stemming`, `Persoon`, `FractieZetelPersoon` (with its `FractieZetel` and `Fractie`), `Vergadering`, `Verslag`, `Activiteit`; `tweede_kamer_search` accepts every entity set of the service
- keyword search is an AND of `contains()` filters on title and subject; a search is sent once with a 40 s timeout and retried only after a 5xx or a dropped connection
- document files via `Document({id})/Resource`; text is extracted from PDF text layers and Word (.docx) files
- debates (`tweede_kamer_debatten`): `Vergadering` with its `Verslag` records (newest first, at most 20 per call, `$skip` for the next ones); the verslag itself (VLOS XML) via `Verslag({id})/resource`, the most corrected version (Gerectificeerd, Gecorrigeerd, Ongecorrigeerd; never a Casco voorpublicatie). There is no full-text search in the API: the XML is parsed and matched in the server. A commissiedebat links to its activiteit page, found by `Activiteit` with the same `Aanvangstijd`; a plenaire dag to `tweedekamer.nl/kamerstukken/plenaire_verslagen/detail/{vergaderjaar}/{nummer}`. Every fragment keeps `persoon_id`, the `objectid` of `<spreker>` (the TK Persoon GUID; Gehoord.de's speakerLabel), and `vergaderingenOp(dag)` lists one day's vergaderingen with a verslag, for the Gehoord koppeling

## Gehoord.de (key required, third party)
- **Wat het is**: Gehoord.de, gemaakt door Jeroen Wollaars, transcribeert automatisch (spraak-naar-tekst) elk debat van Tweede en Eerste Kamer uit de officiële, openbare video-uitzendingen van de Kamers; de sprekers komen uit Kamerdata. Het is een transcriptie door een derde van openbare uitzendingen, **geen officiële overheidsbron**. NL-GOV-MCP gebruikt het met toestemming en een API-sleutel van de maker. Een vindhulp naast de verslagen (`tweede_kamer_debatten`) en de Handelingen, nooit in plaats daarvan.
- **Wat het toevoegt**: een volledige-tekstindex over alle debatten sinds 31 maart 2026 (nieuwste eerst), debatten die nog live zijn, de Eerste Kamer, en een link naar het moment in de video.
- **Base**: `https://gehoord.de/api/v1`; auth `GEHOORD_KEY` als `Authorization: Bearer <sleutel>` (zonder sleutel, of bij HTTP 401: typed `not_configured`). Rate limit 120 verzoeken per minuut (`x-ratelimit-limit`/`x-ratelimit-remaining`); een 429 wordt door de gedeelde http-helper opnieuw geprobeerd. Connector `gehoord`, categorie `live` (cache-TTL 2 min), timeout 15 s.
- **Endpoints** (geverifieerd 4 nov 2026, na de reparaties van de maker): `GET /contributions?q&match&from&to&chamber&party&speaker&debateId&limit(≤200)&offset` (zoeken, nieuwste eerst); `GET /debates?from&to&status&chamber&updatedSince&limit&offset`; `GET /debates/{id}` (met `speakers`); `GET /debates/{id}/contributions?format&updatedSince&order&limit&offset&delimiter` (debatvolgorde). Een onbekende parameter geeft HTTP 400 met de lijst van wat het endpoint wel kent; de client stuurt alleen die (`GEHOORD_PARAMS`). Fouten zijn JSON `{error:{code,message}}` (400 `invalid_request`, 401 `unauthorized`, 404 `not_found`).
- **Geverifieerde eigenaardigheden**: `match=all` (alle woorden, elke volgorde) of `match=any` (één ervan); zonder `match` is `q` één letterlijke frase. In `q` werken "woordgroep" en -woord; het antwoord geeft `query.terms` `{include, exclude}` terug. Een woord van 4 tekens of minder telt alleen als heel woord. `party` is één exact label, hoofdletterongevoelig (`VVD`, `PRO`, `CU`; `GroenLinks-PvdA` vindt niets, een lijst `PRO,GL-PvdA` ook niet). Eén fractie kan meer labels hebben: GroenLinks-PvdA is `GL-PvdA` tot eind september 2026 en `PRO` sindsdien (Eerste Kamer: `PRO`), de ChristenUnie `CU` in de Tweede en `ChristenUnie` in de Eerste Kamer; de server vraagt elk label en voegt samen. `speaker` is de speakerLabel (persoon-id), geen naam: een naam filtert de server zelf, begrensd. `from`/`to` filteren op de vergaderdag zoals de Kamer dateert (een nachtzitting valt onder de dag waarop hij begon). Elke zoektreffer draagt het volledige debat-object (`debateType`, `locationId`, `startedAt`, `tkDebateId`, `tkActivityId`, `tkActivityNumber`, `subtitlesCondensed`, ...). Debatstatus `scheduled`, `live`, `ended`, `cancelled` (Debat Direct haalt een geschrapt debat spoorloos weg; Gehoord zet het sinds 4 nov op `cancelled`) of `error`; `/debates` kent ook `status=all`. `startsAt` is de agendatijd van Debat Direct, `startedAt` altijd de echte aanvang. Sinds 4 nov begint een bijdrage niet meer met het staartje van de vorige spreker (oudere bijdragen zijn niet herzien). De API geeft geen fragmentlink; die wordt gebouwd als `https://gehoord.de/beraadslagingen/{debat_id}?segment={fragment_id}` (opent het debat op dat fragment; de video afspelen vraagt een gratis gehoord.de-account). `debate.url` is de officiële Kamerpagina (debatdirect.tweedekamer.nl of eerstekamer.nl). `speakerLabel` is de TK Persoon-GUID (gelijk aan de spreker-objectid in de VLOS-XML); een senator heeft geen TK-GUID maar het vaste persoons-id van de Eerste Kamer zelf (`https://www.eerstekamer.nl/id/vkyyicefojzk`, in records als `persoon_url`); volgens de maker spreken bewindspersonen in de Eerste Kamer onder hun TK-GUID, maar op 4 nov 2026 had in het embryodebat iedereen een Eerste Kamer-id, de minister (Hermans `vkcro5s6owxu`) en de initiatiefnemers (Paternotte `vkcro5s6ytyg`, Wendel `vmsde69k848w`) ook.
- **Kanttekeningen van de maker** (in elke `access_note`): automatische transcriptie zonder menselijke correctie, goed om te vinden maar niet om te citeren (citeer uit de Handelingen); bij een live debat kunnen sprekers en grenzen nog veranderen, de definitieve versie volgt na afloop; bij vragenuur en grote debatten typt soms een mens de ondertiteling, samengevat en dus niet letterlijk (`subtitlesCondensed: true`); tekst uit de Eerste Kamer heeft geen hoofdletters en geen leestekens.
- **Koppeling met het officiële verslag** (`src/sources/debat-koppeling.ts`): Gehoord is de zoekindex en de terugval; de tekst is het verslag. Eerst direct (`data.koppeling.methode` `debat_id`): Gehoords `tkDebateId` (het Debat Direct-id) is precies de `objectid` van de `<activiteit>` van dat debat in de VLOS (`/vlosCoreDocument/vergadering/activiteit/@objectid`); gemeten op 8 dagen en 158 Gehoord-debatten: 82 van de 84 gehouden debatten met verslag gevonden, de 2 missers hadden een verouderd id bij Gehoord. Het id staat niet in OData. De `<activiteit>` draagt `titel`, `parlisid` (= Activiteit.Nummer als hij gevuld is), `aanvangstijd`/`eindtijd` en alle fragmenten; het fragment wordt binnen die activiteit gezocht. Gehoords debatgrenzen zijn niet altijd die van de VLOS (14 okt 2026: Gehoord rekende de stemmingen na deel 1 van de begroting VWS tot dat debat, de VLOS heeft ze in een eigen activiteit Stemmingen); een treffer die niet in de activiteit staat en buiten haar `aanvangstijd`-`eindtijd` valt, wordt in het hele verslag gezocht. Een begrotingsdebat dat over de dag verdeeld is, is één activiteit per deel (eigen `objectid`, dezelfde `parlisid`), dus de `parlisid` en Gehoords `tkActivityNumber` zijn geen sleutel (Gehoord heeft hem voor plenaire debatten vaak niet, en een geschrapt en een gehouden debat deelden er één). De dag komt uit de Debat Direct-url (`debatdirect.tweedekamer.nl/2026-10-28/...`), anders de vergaderdag; `Vergadering.Datum` is lokale middernacht (+01:00/+02:00), dus er wordt op de Amsterdamse dag gefilterd. Per vergadering het meest gecorrigeerde verslag en daarvan het nieuwste (oudere tussenpublicaties zijn onvolledig). Een plenair verslag verschijnt dezelfde dag of de dag erna, een commissieverslag dagen later; daarvoor valt er niets te koppelen. Een nachtzitting na middernacht is niet gemeten; een plenair debat dat vóór 06:00 begint, wordt ook op de dag ervoor gezocht. Zonder `tkDebateId`, bij een verouderd id of zonder verslag valt de server terug op zaal en tijd (`zaal_tijd`): een Gehoord-debat in de Plenaire zaal is de Plenair-vergadering van dezelfde (Amsterdamse) vergaderdag; elk ander debat een Commissie-vergadering in dezelfde zaal die binnen 45 minuten van de echte start (`startedAt`, anders de agendatijd `startsAt`) begint. De zaal vergelijkt de server op Gehoords `locationId` (`klompezaal`, de vaste sleutel zonder accenten), met de Zaal uit het Gegevensmagazijn op dezelfde sleutel gebracht (beide schrijven "Klompézaal"); zonder `locationId` op `hall`. Gehoords `tkActivityId` is de Activiteit in het Gegevensmagazijn, maar een Activiteit heeft geen navigatie naar Vergadering of Verslag (alleen dezelfde Aanvangstijd; gecontroleerd op `$metadata` en op Activiteit 2026A05087 / Vergadering "Start-ups en scale-ups" van 28 okt 2026): een doodlopend spoor. `tkActivityNumber` geeft wel direct de commissiepagina (`https://www.tweedekamer.nl/debat_en_vergadering/commissievergaderingen/details?id=<Nummer>`); ontbreekt hij, dan neemt de server daarvoor de `parlisid` van de activiteit in het verslag (alleen voor die pagina). Gezien op 4 nov 2026: `GET /debates/303748` gaf 404 terwijl de lijst het debat nog had. Het debattype komt uit de treffer zelf; een debat met status `cancelled` zonder vergadering krijgt `geen_verslag_verwacht`. Daarin het fragment met dezelfde persoon (speakerLabel = spreker-objectid) en de grootste overlap in tijd; de klokken lopen gelijk op de seconde (Gehoord UTC, VLOS Amsterdamse tijd zonder offset). Gemeten op de TK-debatten van 5-30 oktober 2026: elk plenair debat en 33 van 35 commissiedebatten (de andere twee: één was niet doorgegaan, één had na vier dagen nog geen verslag) hebben een vergadering; technische briefings, procedurevergaderingen, rondetafelgesprekken en de constituerende vergadering geen verslag met tekst (soms wel een vergadering met alleen een leeg casco-verslag, dat de server nooit leest). Een plenaire dag heeft tientallen tussenpublicaties; ze zijn cumulatief (de laatste bevat alles tot dan) en lopen een paar uur achter op het debat; een commissiedebat krijgt zijn verslag na 2-12 dagen. De lijst van vandaag wordt daarom maar een minuut gecachet. Een motie die een woordvoerder voorleest staat in de VLOS in een `draadboekfragment soort="Motie indiening"` binnen de woordvoerder (de markeertijden van de woordvoerder dekken het voorlezen) en hoort bij zijn tekst; de procedurele tekst van de voorzitter (opening, schorsing, sluiting) staat in draadboekfragmenten zonder spreker en wordt niet gekoppeld. De woordvoerder-markeertijden omvatten ook de interrupties die erin genest zijn. De Eerste Kamer heeft geen VLOS (status `eerste_kamer`); haar speakerLabel is het eigen persoons-id van de Eerste Kamer, geen TK-GUID.
- **Bronvermelding**: transcripties van Gehoord.de (Jeroen Wollaars, https://gehoord.de).

## Officiële Bekendmakingen
- SRU endpoint `https://repository.overheid.nl/sru`
- connection: `officielepublicaties`
- filters: `w.publicatienaam` (journal), `dt.type` (document kind), `dt.creator` + `w.organisatietype` (publisher; place names are matched in their official spelling, e.g. 's-Gravenhage), `dt.date` (dagtekening) or `dt.available` (publication date); `sortBy` on the same date for `date_newest`/`date_oldest`
- free text goes through `src/utils/sru-cql.ts` (stopwords dropped, phrases and citations kept whole)

## Rijksoverheid
- News/document search: `https://www.rijksoverheid.nl/api/rss?query=<JSON>` — the RSS platform that replaced the retired `opendata.rijksoverheid.nl/v1/documents` API (migration 2 June 2026). `query` carries `filters` (content_type, and `sort_date` for date_from/date_to, the field the site's own period filter uses) + `resultSearchTerm` (server-side keyword). Keyless, returns RSS 2.0 XML, at most 20 items per query.
- School holidays: `https://opendata.rijksoverheid.nl/v1/infotypes/schoolholidays` — still live on the old host; queried per schoolyear.
- The same platform serves the Algemene Rekenkamer (`https://www.rekenkamer.nl/api/rss`) and the SCP (`https://www.scp.nl/api/rss`); see "Algemene Rekenkamer en SCP" below. The platform has been verified live on www.government.nl, www.ilent.nl and www.nvwa.nl as well (not built; adding a site is one entry in `RSS_SITES`).

## Rijksbegroting
- CKAN-compatible search adapter at `/api/3/action/package_search`

## DUO
- CKAN adapter on `https://onderwijsdata.duo.nl`
  - `datastore_search` (per-row) for `duo_schools` and `duo_exam_results` — every DUO resource is `datastore_active`, so rows are filterable server-side
  - `package_search` (catalogue) for `duo_datasets_search`; when it fails with a CKAN "Search Error" (HTTP 409, a broken Solr core — DUO's since 18 Nov 2026: its Lucene 8 index does not load in Lucene 10), a 5xx or a time-out, the tool loads the catalogue with `package_list` + `package_show` (no Solr; cached 1 hour) and searches it locally. Only `package_list`, `package_show`, `package_search`, `group_list` and `datastore_search` are exposed: `current_package_list_with_resources`, `organization_*` and `tag_list` return the portal's HTML
  - `package_show` resolves the current resource id per dataset by resource name, so a DUO re-upload (which mints a new resource id) does not break the connector; the last known id is the fallback
- Datasets used: `adressen_bo` (vestigingen po), `adressen_vo` (vestigingen vo), `adressen_mbo`, `adressen_ho` (instellingen), `03_voex-v1` (slagingspercentages per vestiging, schooljaren 2013–2017)
- Filter semantics: `GEMEENTENAAM` / `PLAATSNAAM` / `POSTCODE` match exactly and are stored uppercase (input is uppercased for you); a school name goes through the datastore full-text `q`
- RIO adapter on `https://lod.onderwijsregistratie.nl/rio-api`

## API register
- JSON API: `https://api.developer.overheid.nl/api-register/v1` (OpenAPI: `/openapi.json`), config `endpoints.apiRegisterApi`. `GET /apis` with `q`, `page`, `perPage` (1-100) and the key in `X-Api-Key` (`OVERHEID_API_KEY`; 401 without it). It returns a bare JSON array of `{id, title, summary, description, organisation{uri,label}, lifecycle{status,version}, adrScore, oasUrl}`.
- `q` matches API titles only, as one phrase ("BAG adressen" finds nothing, "adressen" does). When `q` finds nothing, the tool lists the whole register (`perPage=100`, at most 5 pages; 328 entries in November 2026) and ranks it locally: first by the number of query terms in the title, then in title or summary, then anywhere (description, organisation). More terms rank above fewer, and equal scores keep the register's order. `match_score` carries that rank. `params.mode` says which path answered: `api-search`, `api-list-scored` or `scored-fallback`.
- Links go to the website, `https://apis.developer.overheid.nl/apis/<id>` (config `endpoints.apiRegister`). Keys are requested at `https://apis.developer.overheid.nl/apis/key-aanvragen`.
- Fallback: the keyless HTML pages of `https://apis.developer.overheid.nl/apis` (at most 5 pages, ranked the same way). They are read only when there is no key, or when the API is unreachable, times out, answers 5xx, refuses the key (401/403) or has its circuit open after such failures. A 404, a 429 or a malformed answer is reported as an error. An empty API result stays empty.
- Connectors `api_register` (JSON API, `api.developer.overheid.nl`) and `api_register_pages` (website pages, `apis.developer.overheid.nl`), both category discovery (cache TTL 30 min). Each has its own circuit, so failures of the API cannot close the path through the pages.

## KNMI
- `https://api.dataplatform.knmi.nl/open-data/v1` (requires `KNMI_API_KEY`)
- File lists: `/datasets/{name}/versions/{version}/files` with `orderBy=created&sorting=desc` (newest first; without them the API lists by filename, oldest first)
- Observations: `10-minute-in-situ-meteorological-observations` v1.0; `Actuele10mindataKNMIstations` v2 has had no new files since 2025-10-02
- Warnings and earthquakes try dataset candidates in turn; only a 404 moves on, any other failure (e.g. 429) is an error, never 0 files
- A 429 is the limit of the API key: the error says so, and that the anonymous key KNMI publishes is shared and soon at its limit, with a free registered key as the remedy. The open circuit that a run of 429s causes (every KNMI tool, 5 minutes) carries the same explanation.

## Ruimtelijkeplannen.nl (Wro/Bro)
- WMS GetFeatureInfo on `https://service.pdok.nl/kadaster/ruimtelijke-plannen/wms/v1_0` (`plangebied` layer, EPSG:28992, keyless, CC-0)
- Geocoding via PDOK Locatieserver (`https://api.pdok.nl/bzk/locatieserver/search/v3_1/free`) for gemeente → woonplaats centroids (sampled with 1.5 km half-width) or fallback to a national bbox
- Bbox is validated against the EPSG:28992 (RD New) extent for the Netherlands before any WMS call to avoid wasting circuit-breaker budget on malformed input

## DSO Omgevingsdocumenten
- Presenteren API v8 base: `https://service.omgevingswet.overheid.nl/publiek/omgevingsdocumenten/api/presenteren/v8`
- Requires `DSO_API_KEY` via `x-api-key` header (`Accept: application/hal+json`); without it both tools return a typed `not_configured` error pointing to the request form. The DSO answers a malformed key with HTTP 400 and an unknown or unauthorised one with 401/403; both tools report those as `not_configured` too. The key is trimmed; a key with any character other than visible ASCII (a space inside it too) is never sent (a header error would quote it) and gives `not_configured` without the value
- `POST /regelingen/_zoek` (and `/ontwerpregelingen/_zoek`) for a location, a bevoegd gezag or a provincie area: body `geometrie` (GeoJSON Point in RD New, header `Content-Crs: http://www.opengis.net/def/crs/EPSG/0/28992`; WGS84 is not supported), `bevoegdGezag` (array of lowercase TOOI codes: `gm0344`, `pv26`, `ws0636`, `mnre1034`), `typeBevoegdGezag`; query `size=200`, `page` (from 1), `_sort=-geldigVanaf,identificatie` (on `/ontwerpregelingen/_zoek`: `-registratietijdstip,identificatie`, since ontwerpregelingen cannot be sorted on geldigVanaf; `identificatie` breaks the many ties so pages neither overlap nor skip). A bevoegd-gezag list without a filter is one page; with `query`/`documentType`/`alleen_ter_inzage`, a location or an area up to 10 pages (2,000 records)
- Time travel: `geldigOp` alone means "geldig on that day, in werking today" (the DSO's default for `inWerkingOp`), which leaves out every regeling amended since. The server sends `geldigOp` and `inWerkingOp` with the same day, on `_zoek`, the list, the catalogue and the documentstructuur. Not for ontwerpregelingen
- A provincie area is one `_zoek` with the provincie's code and those of all its gemeenten, taken from the Locatieserver (`fq=type:gemeente AND provinciecode:PV26`, `rows=100`) and kept six hours. Waterschappen and the Rijk are not included
- Locations are geocoded with the keyless PDOK Locatieserver (`https://api.pdok.nl/bzk/locatieserver/search/v3_1/free`, `rows=10`, `centroide_rd`); hits outside the RD extent of the Netherlands are dropped. A leading "postcode", "adres" or "locatie" is removed and a postcode loses its space ("3524 BN" → "3524BN"). A gemeente or woonplaats named at the start or end of the input (by any of its names, also next to a postcode) restricts the hits to that place, asked again with `fq=gemeentenaam:"…"` (or `woonplaatsnaam`) when the first ten lack the address. A word none of the first hits covers is looked up with `fq=type:(gemeente OR woonplaats)`; when it names a place ("Utrecht Centraal Station"), the input is searched within that place, and not finding it there is an error. The rest of the input must resemble the hit: more than half of its words (letters only, three or more, no fillers) must start a word of the hit with the same four letters. An ordinal before the street ("1e", "2de") only matches that street ("1e Hugo de Grootstraat" is "Eerste Hugo de Grootstraat"). With a house number, in this order: the address itself, the same number with another toevoeging, the street's centre, a postcode on the street; a hit on another street (a street word the input lacks, "Oude Kerkstraat" for "Kerkstraat") only after all of those. The street's centre and another street come with a note, as does a woonplaats other than the named gemeente's own name ("Ligt in de woonplaats De Meern (gemeente Utrecht)"). With a postcode only hits with that postcode; without a place, a hit of the same type in another gemeente scoring at least 95 % as high makes the input ambiguous (an error naming the options). These requests, and those for a provincie's gemeenten, run under their own connector `dso_locatieserver` (semi_live), so a PDOK failure during a DSO search does not open the circuit of the BAG or other PDOK tools
- The national catalogue (`GET /regelingen`, about 2,000 regelingen, and `GET /ontwerpregelingen`, about 1,150 ontwerpen; size 200, `_sort=identificatie`, ontwerpen `identificatie,registratietijdstip`) is fetched page by page, three at a time, and kept in memory for six hours, one per day. Today's catalogues are kept apart from those of other days (`geldigOp`, at most three, least recently used out first), so time travel never pushes today's out. An empty catalogue is never kept, and for today it is an error (`malformed_response`). It resolves bevoegd-gezag and provincie names (`aangeleverdDoorEen.naam` → `code`) and answers `query`/`documentType`/`typeBevoegdGezag`/`alleen_ter_inzage` searches without a location, bevoegd gezag or area. Without any filter: `GET /regelingen?size=<rows>&_sort=-geldigVanaf,identificatie` (`/ontwerpregelingen`: `-registratietijdstip,identificatie`)
- Ontwerpregelingen: one record per ontwerpbesluit (`technischId`); `besluitMetadata.citeerTitel` names the ontwerpbesluit (`besluitTitel`), `procedureverloop.bekendOp` its announcement and `procedureverloop.procedurestappen` the begin and end of the inzagetermijn. About a third of recent ontwerpen have no inzagetermijn steps: `terInzage` is then `null`, `eindeInzagetermijnSchatting` is `bekendOp` plus 41 days (six weeks counting the day of bekendmaking), and `mogelijkTerInzage` is set when `bekendOp` lies within the last 56 days (of the known termijnen, nearly all end 41-45 days after `bekendOp`). A termijn in the DSO shorter than 28 days is flagged `inzagetermijnOpvallendKort` (usually a kennisgeving after the fact)
- Bekendmaking of an ontwerp: a `HEAD` of identifier.overheid.nl + `ontwerpbesluitIdentificatie` without following the redirect; the `Location` (`https://zoek.officielebekendmakingen.nl/gmb-2026-409335.html`) gives `bekendmakingId` and `bekendmakingUrl`. For an ontwerp-omgevingsplan whose title names no subject, the publication's title comes from the Officiële Bekendmakingen SRU (`dt.identifier=="gmb-2026-409335"`, `recordSchema=gzd`) as `onderwerp`. At most 25 ontwerpen per search, eight at a time, 4 s per request and 8 s for all; what is not in by then is left out. Results are kept a day (an identifier that leads elsewhere an hour; a 5xx or 429 is asked again). The SRU request runs under connector `dso_bekendmakingen` (semi_live), apart from the bekendmakingen tools' circuit; the `HEAD` is a plain request, logged under that name
- Records that are no rule document of their own stay in the results, marked: `/akn/nl/act/mnre1034/2020/regOW01` (the Omgevingswet, `alleenVerwijzing`) and `/akn/nl/act/mnre1034/2021/OOWATRXX1` (Aansluitdocument Rijk, `technisch`), each with an `opmerking`. `eindGeldigheid` (`geregistreerdMet.eindGeldigheid`) is exclusive: `versieGeldigTotEnMet` is the day before
- With `documentType: "omgevingsplan"`, the voorbeschermingsregels of the plan are named from the same unfiltered answer: type "Voorbeschermingsregels Omgevingsplan" (`regelingtype_015`) by any body, or the generic "Voorbeschermingsregels" (`regelingtype_009`) of a gemeente; never a title with "omgevingsverordening", since provincies type theirs generically too
- Rule text: `GET /regelingen/{uriIdentificatie}/documentstructuur` (`uriIdentificatie` = `identificatie` with every `/` and `-` as `_`) or `GET /ontwerpregelingen/{technischId}/documentstructuur` (components under `_embedded.ontwerpDocumentComponenten`, with `wijzigactie` and the renvooi elements `NieuweTekst`/`VerwijderdeTekst`), next to a `GET` of the regeling itself for title and link. Each component carries STOP XML (`kop`, `inhoud`), converted to plain text by `src/sources/dso-regeltekst.ts` (a tokenizer that stays linear on any input; declarations, comments and processing instructions are skipped). The renvooi gives the text after the change, or with `weergave: "wijzigingen"` only the changes, marked. An omgevingsplan is several MB (Utrecht: 4.8 MB, under a second); the documentstructuur may be up to 32 MiB (other requests keep the 12 MiB cap; the HDSR waterschapsverordening is 11.9 MB, an ontwerp of it 14.4 MB), with a 30 s timeout. Parsed documents are kept 15 minutes, at most four
- Tijdelijke delen: the regeling's `_links.tijdelijkDelen` (the voorbeschermingsregels that are part of an omgevingsplan), at most 10, each by `GET /regelingen/{id}` and, for a `zoekterm`, its `/documentstructuur`; five at a time, 8 s timeout and one retry, kept with the parsed document. A tijdelijk deel's own `_links.tijdelijkDeelVan` names the regeling it belongs to
- For the Omgevingswet (`/akn/nl/act/mnre1034/2020/regOW01`) the DSO holds only a pointer ("De tekst van de Omgevingswet vindt u hier"), not the law; the text tool says so and links https://wetten.overheid.nl/BWBR0037885. The Aansluitdocument Rijk (`/akn/nl/act/mnre1034/2021/OOWATRXX1`) says only that it is there "ten behoeve van technisch aansluiten op DSO"; the text tool calls it a technical record without rules
- `dso_omgevingsdocumenten_search` answers within 45 s or returns a `timeout` error (the search runs on and fills the catalogue cache); the DSO route of `nl_gov_ask` waits 20 s
- Readable links: identifier.overheid.nl + `identificatie` redirects to lokaleregelgeving.overheid.nl for gemeente, provincie and waterschap; + `ontwerpbesluitIdentificatie` to the publication on zoek.officielebekendmakingen.nl. For Rijk regelingen the identifier does not resolve (except the Omgevingswet and Omgevingsregeling, which redirect to wetten.overheid.nl): an `identificatie` ending in a BWBR id links to wetten.overheid.nl, others to Regels op de kaart


## Nieuwe bronnen (v0.2)

## data.politie.nl (misdaadcijfers)

- **Connector**: `data_politie` (category: static)
- **Endpoint**: `https://dataderden.cbs.nl/ODataApi/OData/{tableId}` (CBS "dataderden" OData v3, keyless)
- **Kerntabellen**: `47013NED` (geregistreerde misdrijven; dimensies SoortMisdrijf, RegioS, Perioden), `47018NED` (maandcijfers wijk/buurt), `84468NED`.
- **Auth**: geen (openbaar). Deelt host met CBS StatLine-derden; connector wordt daarom expliciet meegegeven aan elke request.
- **Gedrag**: filtert `TypedDataSet` op RegioS/SoortMisdrijf/Perioden via `$filter` (eq + startswith voor jaartallen). RegioS/SoortMisdrijf accepteren code of naam (naam wordt via de dimensie-lijst omgezet). `dimension`-modus levert geldige filterwaarden (Key/Title) uit RegioS, SoortMisdrijf of Perioden.

## CBS Iv3 (gemeente-/provinciefinanciën)

- **Connector**: `cbs_iv3` (category: static)
- **Endpoint**: `https://dataderden.cbs.nl/ODataApi/OData/{tableId}` (CBS "dataderden" OData v3, keyless)
- **Kerntabel**: `45071NED` (gemeentefinanciën; dimensies Gemeenten, TaakveldBalanspost, Categorie, Verslagsoort).
- **Auth**: geen (openbaar). Deelt host met CBS StatLine-derden; connector wordt expliciet meegegeven aan elke request.
- **Gedrag**: filtert `TypedDataSet` op Gemeenten/TaakveldBalanspost/Categorie/Verslagsoort via `$filter` (eq, gecombineerd met `and`). Alle dimensies accepteren code of naam (naam wordt via de dimensie-lijst omgezet; bv. Verslagsoort 'begroting'/'jaarrekening'). `dimension`-modus levert geldige filterwaarden (Key/Title).

## BWB geconsolideerde wetgeving (wetten_bwb)

- Endpoint: `https://zoekservice.overheid.nl/sru/Search` (KOOP SRU, `x-connection=BWB`, `version=1.2`, `operation=searchRetrieve`).
- Auth: geen (keyless).
- Categorie: static.
- Bron: geconsolideerde nationale wet- en regelgeving (Basiswettenbestand) zoals ontsloten via wetten.overheid.nl.
- Gedrag: BWB gebruikt eigen SRU-indexen; generieke indexen (cql.textAndIndexes, dcterms.title) worden geweigerd. De vrije zoekterm wordt op de titel-index `overheidbwb.titel` gematcht (meerwoords termen als CQL-phrase gequote).
- Versies: elk SRU-record is één toestand (versie) van een regeling. `wetten_bwb_search` voegt `and overheidbwb.geldigheidsdatum=<peildatum>` toe (standaard vandaag, Europe/Amsterdam) en houdt per regeling één record; van twee versies op dezelfde dag de latere (`zichtperiode_startdatum`, dan het versienummer van de toestand). Velden uit `bwbipm`: `geldigheidsperiode_startdatum`/`_einddatum` (→ `geldig_vanaf`/`geldig_tot`; einddatum 9999-12-31 betekent geen einde), `toestand`, `rechtsgebied`; uit `enrichedData`: `locatie_toestand` (→ `xml_url`); `owmskern.modified` is `metadata_gewijzigd`, de wijziging van het metadatarecord, niet van de wet.
- Afkortingen: `wetten_bwb_tekst` zoekt een `wet` eerst in een kleine vaste lijst (de boeken van het BW en namen waarvan de officiële afkorting ontbreekt of gedeeld wordt; elk id gecontroleerd tegen de SRU, 11 okt 2026), dan in de index `overheidbwb.afkorting` op de peildatum, dan exact op titel (`overheidbwb.titel`), en ten slotte op andere data. Een afkorting die meerdere regelingen delen geeft kandidaten.
- Tekst: de XML van de versie (`https://repository.officiele-overheidspublicaties.nl/bwb/…`, uit `locatie_toestand`), tot 25 MiB met een timeout van 60 s, niet in de gedeelde HTTP-cache; de geparste versie blijft 24 uur bewaard (hooguit vier). Een download die geen toestand is (een HTML-onderhoudspagina, een lege of afgebroken XML; de repository geeft dan toch 200) is een `malformed_response` en wordt niet bewaard. Deeplinks per artikel komen uit de JCI van het artikel (`https://wetten.overheid.nl/jci1.3:c:BWBR0005537&artikel=3:4`, met `&g=<peildatum>` voor een andere dag dan vandaag).
- Licentie/authenticiteit: geconsolideerde tekst van KOOP; alleen de publicatie in Staatsblad of Staatscourant is authentiek.

## CVDR lokale regelgeving (cvdr)

- Endpoint: `https://zoekservice.overheid.nl/sru/Search` (KOOP SRU, `x-connection=cvdr`, `version=1.2`, `operation=searchRetrieve`).
- Auth: geen (keyless).
- Categorie: static.
- Bron: Centrale Voorziening Decentrale Regelgeving — verordeningen en regelingen van gemeenten, provincies en waterschappen.
- Gedrag: CVDR ondersteunt de default cql.serverChoice niet; vrije zoektermen lopen via de `keyword`-index, één `keyword=`-clause per woord met AND (de index kent geen phrase search); hoofdletter-OR en -NOT tussen woorden worden CQL-operators. `organization` gaat naar de `creator`-index (hele woorden, ook de officiële spelling van Den Haag en Den Bosch), `organization_type` naar `organisatieType`. `startRecord`/`maximumRecords` pagineren server-side en `numberOfRecords` is het echte totaal. Records worden genarmaliseerd naar CVDR-identifier, titel, uitvaardigende gemeente/organisatie (creator), datum (issued/modified) en een canonieke `lokaleregelgeving.overheid.nl`-link (preferredUrl uit enrichedData, met opbouw uit de identifier als fallback).

## PDOK Bestuurlijke Gebieden (bestuurlijke_gebieden)

- Endpoint: `https://api.pdok.nl/kadaster/bestuurlijkegebieden/ogc/v1` (OGC API Features, GeoJSON).
- Keyless. Category: static (60m cache). Bijgewerkt op basis van de kadastrale registratie (BRK).
- Collecties: `gemeentegebied`, `provinciegebied`, `landgebied`.
- Zoek op exacte `naam` (hoofdlettergevoelig, exacte match op de naam-property), `code`, of een RD New (EPSG:28992) bbox (met `bbox-crs`). Geeft naam, code, identificatie, bovenliggende provincie/land, berekende bbox/centroïde en optioneel de volledige GeoJSON-geometrie terug.
- LET OP: host api.pdok.nl matcht in inferConnectorName op "pdok.nl" → "pdok_bag"; de bron geeft daarom altijd expliciet `connector: "bestuurlijke_gebieden"` mee.

## PDOK BRK Kadastrale Kaart (brk_kadastrale_kaart)

- Endpoint: `https://api.pdok.nl/kadaster/brk-kadastrale-kaart/ogc/v1` (OGC API Features, GeoJSON).
- Keyless. Category: semi_live (10m cache); brondata wordt dagelijks bijgewerkt.
- Collecties: `perceel`, `kadastralegrens`, `openbareruimtenaam`, `bebouwing`, `nummeraanduidingreeks`.
- bbox-gedreven: geef een RD New (EPSG:28992) bbox 'minx,miny,maxx,maxy' (met `bbox-crs`). Geeft de kadastrale aanduiding (gemeente/sectie/perceelnummer), grootte (m2), berekende bbox/centroïde en optioneel de volledige GeoJSON-geometrie terug. Geen persoonsgegevens.
- LET OP: host api.pdok.nl matcht in inferConnectorName op "pdok.nl" → "pdok_bag"; de bron geeft daarom altijd expliciet `connector: "brk_kadastrale_kaart"` mee.

## PDOK BAG panden en verblijfsobjecten (bag_panden_wfs, bag_panden_ogc)

- Endpoints: BAG WFS `https://service.pdok.nl/lv/bag/wfs/v2_0` (feature types `bag:pand`, `bag:verblijfsobject`; GeoJSON in `srsName=EPSG:4326`, max 1.000 per pagina, `startIndex`, `resultType=hits`) en BAG OGC API Features v2 `https://api.pdok.nl/kadaster/bag/ogc/v2` (collecties `pand`, `verblijfsobject`; cursor-paginering, geen `numberMatched`).
- Keyless. Category: semi_live (10m cache); brondata dagelijks bijgewerkt.
- De WFS bevat alleen bestaande objecten (geen 'Pand gesloopt', 'Niet gerealiseerd pand', 'Pand ten onrechte opgevoerd', 'Verblijfsobject ingetrokken' e.d.); die komen uit de OGC API, die ook `documentdatum`, `documentnummer` en `geconstateerd` geeft. De WFS antwoordt in honderden milliseconden, de OGC API in seconden tot een minuut (gemeten november 2026), daarom twee connectors met elk een eigen circuit.
- Filter: FES 2.0 met de bbox in het filter (WFS staat `bbox` naast `filter` niet toe); WGS84-envelopes in `urn:ogc:def:crs:EPSG::4326` zijn lat/lon.
- LET OP: beide hosts matchen in inferConnectorName op "pdok.nl" → "pdok_bag"; de bron geeft daarom altijd expliciet `connector` mee.

## BRON Verkeersongevallen (Rijkswaterstaat WFS)

- **Connector:** `bron_ongevallen` (category: static — jaarlijkse update)
- **Endpoint:** `https://geo.rijkswaterstaat.nl/services/ogc/gdr/verkeersongevallen_nederland/ows` (OGC WFS 2.0.0)
- **Auth:** geen (keyless)
- **Feature types:** `ongevallen_2022`, `ongevallen_2023`, `ongevallen_2024`, `ongevallen_2022_2024` (gecombineerd), plus `wegvakgeografie_01012025` (niet ontsloten via deze tool).
- **Werking:** `GetFeature` met `outputFormat=application/json` (GeoJSON), `srsName=EPSG:28992`, `count=` en een `bbox=minx,miny,maxx,maxy,EPSG:28992` in RD New. De bbox is verplicht; zoeken over de volledige landelijke dataset wordt geweigerd. `numberMatched` uit de respons levert het echte totaal (kan groter zijn dan de opgehaalde pagina). Severity (`afloop`), gemeente en straat/plaats worden client-side gefilterd.
- **Records:** ongeval-id, aard, afloop (Letsel/Dodelijk/UMS), aantal partijen, betrokken vervoerswijzen (partij_N_objecttype), straatnaam/woonplaats/gemeente/provincie, maximumsnelheid en RD-coördinaten.

## NZa Zorgbeeld (wachttijden MSZ)

- **Endpoint:** `https://zorgbeeld.nza.nl/openapi/WaitingTimeMSZ` (GET, keyless, geen auth)
- **Formaat:** XML (root `<TL_RESTs>` met `<TL_REST>`-records). OpenAPI-spec: `https://zorgbeeld.nza.nl/rest-doc/openapi/swagger.json`.
- **Query-param:** alleen `KVKNummer` (server-side beperking tot één zorgaanbieder). Overige filtering (zoekterm, specialisme, behandeltype) gebeurt client-side op de opgehaalde set.
- **Gedrag:** actuele wachttijden medisch-specialistische zorg per instelling/locatie/specialisme/behandeltype. Levert zorgaanbieder, specialisme, wachttijd in dagen, peildatum (`Date`), adres, KVK/AGB-codes. `WaitingTime` ontbreekt bij `InsufficientObservations=Ja` (dan `waitingTimeDays: null`). Zonder `kvk` wordt de volledige set opgehaald (grote payload); `total` telt eerlijk de treffers in de opgehaalde snapshot.

## Register van Overheidsorganisaties (ROO / TOOI)

- **Connector:** `overheidsorganisaties` (static, keyless)
- **Endpoint:** `https://api-organisaties.overheid.nl/v1/overheidsorganisaties` (lijst) en `.../{organisatieUri}/contact`, `.../{organisatieUri}/adressen` (verrijking)
- **Auth:** geen sleutel nodig. Fair use: 100 req/s.
- **OpenAPI:** https://api-organisaties.overheid.nl/v1/openapi.json
- **Gedrag:** De lijst-endpoint levert een platte JSON-array van `{ label, type, uri }` zonder server-side naamfilter of paginering. De connector haalt de volledige lijst op en filtert client-side op naam (ongevoelig voor hoofdletters, accenten, apostroffen en koppeltekens). Afkortingen, afwijkende officiële namen en einddatums komen in één gecachete query uit het TOOI SPARQL-endpoint (`https://standaarden.overheid.nl/tooi/sparql`, eigen connector `tooi_sparql`, zodat een TOOI-storing het register zelf niet blokkeert). Optioneel `type`-filter (TOOI-ontologie-URI) wordt wel server-side meegegeven. Teruggegeven treffers worden (tot 15) verrijkt met website + telefoon (`/contact`) en bezoekadres (`/adressen`); verrijking is best-effort en breekt de zoekopdracht niet bij fouten. Nuttig als utility voor cross-source koppeling: naam -> canonieke TOOI-URI.

## OVapi (realtime openbaar vervoer)

- **Endpoint:** `http://v0.ovapi.nl/tpc/{timingPointCode}` (halte + realtime passages). Aanvullend: `http://v0.ovapi.nl/stopareacode/{code}` en de GTFS static index `https://gtfs.ovapi.nl/nl/`.
- **Auth:** geen (keyless). Let op: `v0.ovapi.nl` draait op **plain HTTP** (geen geldig HTTPS-cert) — de `http://`-URL is bewust en correct.
- **Categorie:** live (cache-TTL 2 min).
- **Gedrag:** geeft per halte (timingpointcode) de actuele vertrekken terug: lijn (`LinePublicNumber`), bestemming (`DestinationName50`), transporttype, geplande (`TargetDepartureTime`) + verwachte (`ExpectedDepartureTime`) vertrektijd, vertraging in minuten en realtime status (`TripStopStatus`). Gesorteerd op verwachte vertrektijd. De gebruiker heeft een **haltecode** nodig (bv. 32002646), op te zoeken via 9292 of de GTFS-index.

## BRO — Basisregistratie Ondergrond (publieke REST-services)

- **Endpoint (base):** `https://publiek.broservices.nl/`
  - Object-services (leveren XML, GML-achtig `dispatchDataResponse`): `/gm/gmw/v1/objects/{broId}` (grondwatermonitoringput), `/gm/gld/v1/objects/{broId}` (grondwaterstanddossier), `/gm/gmn/v1/objects/{broId}` (monitoringnet), `/sr/cpt/v1/objects/{broId}` (sondering), `/sr/bhrgt/v2/objects/{broId}` (geotechnisch booronderzoek).
  - Refcodes (JSON): `/bro/refcodes/v1/domains` (referentiecodelijsten).
- **Key vereist:** Nee. Keyless publieke leveringsservices (geen PKI-clientcertificaat nodig voor deze publieke read-only services).
- **Gedrag:** Een zoekterm die matcht op een BRO-id-patroon (3 letters + cijfers, bv. `GMW000000036287`) wordt gerouteerd naar de bijbehorende XML-objectservice; de put/objectgegevens worden genormaliseerd naar broId, objecttype, kwaliteitsregime, registratiestatus + WGS84 (EPSG:4258) en RD (EPSG:28992) coördinaten. Elke andere zoekterm filtert de BRO refcode-domeinen (JSON) op naam/omschrijving. Category: `semi_live`.

## NED.nl — Nationaal Energie Dashboard

- **Endpoint:** `https://api.ned.nl/v1/utilizations` (vervangt het verouderde `api.netanders.io/v1`).
- **Auth:** VERPLICHT. Persoonlijke API-sleutel via je NED-account (https://ned.nl/nl/api), meegestuurd als HTTP-header `X-AUTH-TOKEN: <api-key>`. Env-var `NED_API_KEY`.
- **Rate limit:** 200 requests / 5 minuten.
- **Respons:** Hydra / JSON-LD (API Platform): records in `hydra:member`, totaal in `hydra:totalItems`, paginatie via `hydra:view`.
- **Gedrag:** Levert opwek/verbruik per energiebron (zon, wind op land, wind op zee, fossiel gas, kern, aardgas, elektriciteitsvraag) en periode: capaciteit (kW), volume (kWh), benuttingsgraad (%), CO2-emissie (kg) en emissiefactor. Ondersteunt forecasts (classification=1) en gemeten waarden (classification=2). Parameters: `point` (gebied), `type` (energiebron), `granularity` (10min/kwartier/uur/dag/maand/jaar), `granularitytimezone` (UTC/CET), `activity`, `classification`, en tijdvenster via `validfrom[after]`/`validfrom[before]`.

## EP-Online energielabels (RVO)

- **Tool:** `ep_online_energielabel`
- **Endpoint:** `https://public.ep-online.nl/api/v5/PandEnergielabel/Adres` (postcode + huisnummer) en `.../PandEnergielabel/AdresseerbaarObject/{bagId}`
- **Auth:** VERPLICHT. `EP_ONLINE_API_KEY` als kale waarde in de `Authorization`-header (geen `Bearer`-prefix). Aanvragen via https://www.ep-online.nl/.
- **Categorie:** semi_live (cache-TTL 10m).
- **Gedrag:** Read-only lookup van geregistreerde energielabels uit het landelijke EP-Online register. Sluit aan op de BAG-adresflow (postcode+huisnummer, of BAG verblijfsobject-id). Geeft energieklasse, registratie-/opnamedatum, geldig-tot, gebouwtype, BAG-ids en energie-indicatoren (EnergieIndex, energiebehoefte, primaire fossiele energie, aandeel hernieuwbaar, berekend energieverbruik, bouwjaar). Een adres zonder geregistreerd label geeft een leeg resultaat.

## NS Reisinformatie (key required)
- Base: `https://gateway.apiportal.ns.nl/reisinformatie-api/api`
- Endpoints per operatie (versies verschillen): `v3/disruptions` (verstoringen + werkzaamheden), `v2/departures` (vertrektijden per station), `v2/arrivals` (aankomsttijden), `v3/trips` (reisadvies from/to)
- Auth: `NS_API_KEY` via header `Ocp-Apim-Subscription-Key` (Azure API Management gateway); zonder sleutel geeft de tool een typed `not_configured` error met aanvraaglink (https://apiportal.ns.nl/)
- **Belangrijk — juiste product**: registreer op https://apiportal.ns.nl/ en abonneer op het **"Ns-App"**-product; dat bevat de Reisinformatie API (gratis externe tier ~300 requests/5 min). NIET het "Public-Travel-Information"-product: dat bevat alleen de verouderde Price API en NS keurt daar geen nieuwe abonnementen meer op goed. De primary key staat daarna op je NS-portal Profiel-pagina.
- Realtime data (categorie `live`, cache-TTL 2 min). Tijden zijn ISO-8601 in Europe/Amsterdam.
- Records zijn lean: id, title, url (publieke NS-deeplink), type, date + domeinvelden (direction/track/operator voor departures, phase/cause/type voor disruptions, transfers/duration voor trips).

## DNB Statistics API

- **Connector**: `dnb` (category `static`)
- **Tool**: `dnb_statistics_search`
- **Gateway (API-calls)**: `https://api.dnb.nl` — bijv. `GET https://api.dnb.nl/statisticsdata/<versie>/<dataset-slug>`. LET OP: `api.portal.dnb.nl` is alleen de developer-portal-website (accounts + subscriptions); data-calls dáárheen geven 404 HTML.
- **Auth**: KEY-VEREIST. Subscription key via HTTP-header `Ocp-Apim-Subscription-Key`. Gratis: maak een My DNB-account op https://api.portal.dnb.nl/, abonneer op het product **'Public'** en genereer de key op de productpagina (self-service, geen goedkeuring; rate limit 30 calls/min). Kopieer de primary key naar `DNB_API_KEY`.
- **Data**: Engelstalige datasets o.a. rente, wisselkoersen, hypotheken, balansen pensioenfondsen/verzekeraars, betalingsbalans. Respons is `{ records: [...], lastReleaseDate, _metadata }`; per datapunt periode/waarde (+ dataset-specifieke velden zoals currency/typeOfRate).
- **Catalogus**: de lijst met datasets staat op het portaal achter een login. `src/sources/dnb-catalog.ts` is daarom gegenereerd uit de officiële OpenAPI 3-definitie (versie `v2026061000`, 88 datasets: slug, titel, korte beschrijving, eenheid, dimensievelden, deprecated-vlag). Vernieuwen: download de definitie op het portaal (APIs → DNB Statistics API → API definition, OpenAPI v3 JSON) en draai `node scripts/generate-dnb-catalog.mjs <pad/naar/definitie.json>`. `dnb_statistics_search` zonder `dataset` doorzoekt deze catalogus (geen key nodig).
- **dataset-argument**: een kale slug uit de catalogus (bijv. `exchange-rates-of-the-euro-and-gold-price-day`, wordt `statisticsdata/v2026061000/<slug>`), het pad `statisticsdata/<versie>/<dataset-slug>`, of een volledige URL op `https://api.dnb.nl/...`. Een onbekende slug geeft `invalid_input` met de dichtstbijzijnde slugs (geen 404 van DNB); een pad onder een andere versie gaat ongewijzigd door. Omdat elk verzoek de subscription key meedraagt, wordt elke andere URL (andere host, `http`, een poort of gebruikersnaam, een ander schema) zonder verzoek geweigerd met een `invalid_input`-fout. De datapunt-parser is defensief (accepteert records/observations/data/value/results-containers en period/value/unit in diverse casings; `marketValue` waar de catalogus dat aangeeft).
- **Query-parameters**: alleen `page`, `pageSize` (standaard 2000, minimaal 500, 0 = alles), `sort` (`period asc|desc`) en `sortDirection`. De connector vraagt `pageSize=2000&sort=period&sortDirection=desc` (nieuwste eerst) en filtert periode en tekst client-side, met hooguit 5 pagina's per aanroep.
- **Deprecation**: `_metadata.isDeprecated` en `expectedRemovalDate` komen in `access_note` en in de records (`deprecated`, `expected_removal_date`); `lastReleaseDate` als `last_release_date`. Op 6 nov 2026 markeerde DNB `macroeconomic-scoreboard-quarter`/`-year` als deprecated (verwijdering 27 jan 2027) en voegde vijf endpoints toe (o.a. `top-25-largest-categories-of-domestic-spending-quarter`, `mfi-household-deposits-and-loans-volumes-month`).
- **Licentie**: CC-BY 4.0.


## Nieuwe bronnen (v0.3)

## TenderNed (aanbestedingen)

- **Connector**: `tenderned` (category `semi_live`), plus `tenderned_recheck` voor de controle van sluitingsdata in de zoektool (eigen circuit breaker en slots, category `other` met dezelfde cache-TTL van 10 minuten)
- **Tools**: `tenderned_aanbestedingen_search`, `tenderned_aanbesteding_get`
- **Endpoints**: `https://www.tenderned.nl/papi/tenderned-rs-tns/v2/publicaties` (lijst), `/publicaties/{id}` (detail), `/publicaties/{id}/gerelateerd` (andere publicaties van dezelfde procedure), `/publicaties/{id}/html` (weergave met waarden, winnaars en contractdata), `/publicaties/{id}/pdf` (officiële aankondiging als PDF), `/aanbestedendediensten` (register van aanbestedende diensten)
- **Auth**: geen (publieke `papi`-API)
- **Geverifieerde queryparameters**: `search` (vrije tekst, woorden met OR), `typeOpdracht` (`L`=leveringen, `D`=diensten, `W`=werken), `procedure` (o.a. `OPE`, `NOP`, `MAC`, `OZB`, `CCD`), `publicatieDatumVanaf`, `publicatieDatumTot` (JJJJ-MM-DD), `aanbestedendeDienstId` (herhaalbaar; ids uit `/aanbestedendediensten`), `sort` (`relevantie` of `tappublicatiedatum`), `page` (0-based, max 99), `size` (max **100**, hoger geeft HTTP 400). Alleen de eerste 10.000 resultaten van een query zijn dus bereikbaar.
- **Belangrijk**: onbekende parameters worden stil genegeerd (geen 400). Een niet-ondersteund filter lijkt dus te werken terwijl het álles teruggeeft — daarom stuurt de connector uitsluitend bovenstaande, live geverifieerde parameters mee.
- **Detail**: CPV-codes, NUTS-regio, juridisch kader, procedure, aanvang/voltooiing opdracht, gunningsstatus en gerelateerde publicaties. Met `include_text` wordt de tekstlaag van de aankondigings-PDF geëxtraheerd (`utils/pdf-text.ts`).
- **Sortering**: `sort=relevantie` of `sort=tappublicatiedatum` (nieuwste eerst); de tool kiest relevantie bij een zoekterm en anders nieuwste eerst.
- **Sluitingsdatum marktconsultaties (MAC)**: TenderNed's veld `sluitingsDatumMarktconsultatie` wordt los van de aankondiging ingevoerd en wijkt er vaak van af: bij 24 van de 40 nieuwste marktconsultaties verschilde het van de termijn in de aankondiging, 19 keer later (gecontroleerd 11 okt 2026). Daarom is de termijn uit de aankondiging zelf leidend: het eForms-veld 'Termijn ontvangst antwoorden' ('Deadline for receipt of answers'), met tijd en UTC-offset, uit `/publicaties/{id}/html`, anders uit de PDF-tekst, van de laatste rectificatie als die er is (`sluitings_datum_bron: "aankondiging"`). Het TenderNed-veld blijft in `sluitings_datum_oorspronkelijk`, `sluitings_datum_opmerking` legt het verschil uit, en `sluitings_datum_gecontroleerd` is alleen `true` als de aankondiging de datum bevestigt. De zoektool controleert recente marktconsultaties binnen dezelfde limieten als de andere sluitingsdata (max. 50 per aanroep, ongeveer 3 seconden), met één extra request voor de HTML-weergave (en één voor de rectificatie).

## Tuchtrecht (KOOP SRU)

- **Connector**: `tuchtrecht` (category `static`)
- **Tool**: `tuchtrecht_search`
- **Endpoint**: `https://repository.overheid.nl/sru` met `c.product-area==tuchtrecht` (~48k uitspraken)
- **Auth**: geen
- **Dekking**: tuchtcolleges gezondheidszorg (regionaal + centraal), advocatuur, notariaat, accountants, diergeneeskunde, gerechtsdeurwaarders. **Rechtspraak.nl bevat deze uitspraken niet** — `nl_gov_ask` routeert tuchtrechtvragen daarom vóór de Rechtspraak-route.
- **Velden**: ECLI, college, instantiedomein/-plaats, zaaknummer, beslissing, uitspraakdatum, onderwerp, samenvatting, `tuchtrecht.overheid.nl`-link en de PDF-manifestatie uit `enrichedData/itemUrl`.
- **Filters**: `dt.creator=="<college>"` (exact) en `dt.modified>=/<=` (ISO-datum).

## Samenwerkende Catalogi (KOOP SRU)

- **Connector**: `samenwerkende_catalogi` (category `static`)
- **Tool**: `samenwerkende_catalogi_search`
- **Endpoint**: `https://repository.overheid.nl/sru` met `c.product-area==samenwerkendecatalogi` (~55k productbeschrijvingen)
- **Auth**: geen
- **Inhoud**: welk product/dienst een gemeente, provincie of waterschap aanbiedt (paspoort, gehandicaptenparkeerkaart, schuldhulpverlening …), met organisatie, organisatietype, gebied, doelgroep en samenvatting.
- **Filters**: `dt.creator=="<organisatie>"` (exact) en `dt.modified>=/<=`.

### CQL-let op (geldt voor alle KOOP SRU-collecties)

Meerdere woorden vrije tekst moeten als losse termen met `AND` worden verbonden: `... AND tuchtklachten huisarts` is een **CQL-syntaxfout** die het endpoint beantwoordt met een diagnostic zónder records (stil nul-resultaat), en een phrase (`"tuchtklachten huisarts"`) matcht niets omdat deze indexen geen phrase-search hebben. `src/utils/sru-cql.ts` doet die splitsing centraal; dit repareerde meteen dezelfde latente bug in `officiele_bekendmakingen_search`.

## BRP Gewaspercelen (RVO, PDOK WFS)

- **Connector**: `brp_gewaspercelen` (category `static`)
- **Tool**: `brp_gewaspercelen_search`
- **Endpoint**: `https://service.pdok.nl/rvo/brpgewaspercelen/wfs/v1_0`, featuretype `brpgewaspercelen:BrpGewas`
- **Let op de host**: `api.pdok.nl/rvo/brpgewaspercelen/...` (OGC API Features) bestaat **niet** voor deze dataset (HTTP 404); alleen de `service.pdok.nl` WFS.
- **Auth**: geen
- **Velden**: gewas, gewascode, category (Bouwland/Grasland/Natuurterrein/Landschapselement/Braakland), jaar, status + polygon. Oppervlakte wordt lokaal berekend (shoelace, inclusief aftrek van binnenringen) omdat de bron geen oppervlakteveld levert.
- **Filtering**: de service is MapServer-based en negeert `cql_filter`; bbox is dus de enige server-side selector en gewas/categorie/jaar filteren client-side. Gemeentenaam wordt via de gedeelde geo-primitive (`utils/geo.ts`, ±8 km) naar een bbox omgezet.
- **Totaal**: het GeoJSON-antwoord bevat geen `numberMatched`; het totaal komt uit een aparte `resultType=hits`-call (kleine XML-respons) die parallel loopt en bij falen simpelweg het aantal opgehaalde features gebruikt.

## Kiesraad — Databank Verkiezingsuitslagen

- **Connector**: `verkiezingsuitslagen` (category `static`)
- **Tool**: `verkiezingsuitslagen_search`
- **Endpoints**: `https://www.verkiezingsuitslagen.nl/verkiezingen/detailJson/{code}` (landelijk + regio-index) en `/detailJson/{code}/{stemregioId}` (provincie/gemeente). De verkiezingenlijst wordt uit de server-rendered overzichtspagina `/verkiezingen` geparsed; een JSON-lijstendpoint bestaat niet.
- **Auth**: geen
- **TLS**: de server stuurt alleen zijn leaf-certificaat, zonder het tussencertificaat Sectigo Public Server Authentication CA DV R36, en Node vult dat niet zelf aan (`UNABLE_TO_VERIFY_LEAF_SIGNATURE`). De connector levert het mee (`SECTIGO_DV_R36_INTERMEDIATE_PEM`, als `extraCa` van `http.ts`): alleen voor deze host, pas als fetch de keten weigert, en met de volledige controle tot een root van Node. Stuurt de site later de hele keten, dan gaat alles via fetch zoals bij elke bron.
- **Codes**: `TK`, `EK`, `EP`, `GR`, `PS`, `WS`, `ER`, `KC` + datum, bv. `TK20251029`.
- **Velden**: per partij stemmen, percentage en zetels; per gebied kiesgerechtigden, opkomst(percentage), geldige/blanco/ongeldige stemmen. Kiesraad levert Nederlandse getalnotatie (`1.790.634`, `16,94%`); de connector zet die om naar echte getallen.
- **Beperking**: de databank gaat tot gemeenteniveau. Uitslagen per stembureau en voorkeurstemmen per kandidaat staan als bestanden op data.overheid.nl en zitten niet in deze tool.

## EUR-Lex / CELLAR (EU-wetgeving)

- **Connector**: `eu_cellar` (category `static`)
- **Tools**: `eurlex_search`, `eurlex_document`, `eurlex_nl_omzetting`
- **Endpoint**: `https://publications.europa.eu/webapi/rdf/sparql` (CELLAR, Publicatiebureau van de EU)
- **Auth**: geen
- **Gedrag**: exacte CELEX-lookups en Virtuoso free-text (`bif:contains`) op titels; `FILTER(CONTAINS/REGEX)` scant het hele corpus (>10 s) en wordt niet gebruikt. Citaten (`Verordening (EU) 2016/679`, `Richtlijn 95/46/EG`) worden lokaal naar CELEX genormaliseerd; een zoekterm die alleen een documentnummer is ('2016/679') wordt een `VALUES`-lookup op de kandidaat-CELEX-nummers (verordening, richtlijn en besluit; vóór 2015 nummer/jaar), aangevuld met titels die dat nummer citeren. Wijzigings- en intrekkingshandelingen en HvJ-arresten komen uit de CELLAR-relaties van de handeling. Omzettingsmaatregelen komen uit de CELLAR-metadata van de richtlijn, gefilterd op Nederland.
- **Links**: `eurlex_url` (`https://eur-lex.europa.eu/legal-content/NL/TXT/?uri=CELEX:<celex>`) en `cellar_url` (`https://publications.europa.eu/resource/celex/<celex>`).
- **Licentie/bronvermelding**: EUR-Lex-inhoud is herbruikbaar met bronvermelding; alleen de elektronische editie van het Publicatieblad van de EU is authentiek.

## LiDO — Linked Data Overheid (verwijzingen)

- **Connector**: `lido` (category `semi_live`)
- **Tools**: `lido_verwijzingen` (tellingen), `lido_verwijzingen_lijst` (de gekoppelde documenten)
- **Endpoints**: `https://linkeddata.overheid.nl/service/get-id` en `/service/get-aantal-per-informatietype` (publieke services), plus `/service/get-links?output=xml` voor de lijst (KOOP/Logius, XML)
- **Auth**: geen voor de publieke services. `get-links` staat bij LiDO onder "Niet-publieke services", maar LiDO dwingt geen account af (sept. 2026: zonder, met juiste en met onjuiste inloggegevens allemaal HTTP 200). Optioneel `LIDO_USERNAME` + `LIDO_PASSWORD`: alleen als beide gezet zijn gaat HTTP Basic auth mee, en uitsluitend op `get-links`. `/sparql` wordt niet gebruikt (weigert Basic auth).
- **Invoer**: ECLI, BWB-id (+ artikel), CELEX of OEP-publicatie (`stb-2018-401`, `stcrt-2024-20264`).
- **Gedrag**: tellingen komen uit `get-aantal-per-informatietype`; de lijst uit `get-links` met `start` (0-based offset) en `rows` (max. 100; LiDO valt daarboven stil terug op 20). Het totaal is de som van de `obj_type`-facetten; LiDO telt en pagineert per verwijzing, dus een document met meerdere verwijzingen staat meermaals in de upstream-lijst (de tool toont het per pagina één keer). Het typefilter gebruikt LiDO's eigen syntax `fq={!tag=obj_type}obj_type:"<type>"` (ongedocumenteerd voor `get-links`, wel door LiDO zelf gebruikt in portaal-URL's). Een onbekend ext-id geeft bij `get-links` een lege HTTP 400; dat wordt pas als "onbekend" gelezen na bevestiging via `get-aantal-per-informatietype`. Bij BWB gelden tellingen en lijst voor de meest recente versie.
- **Licentie**: CC0.

## Algoritmeregister (algoritmes.overheid.nl)

- **Connector**: `algoritmeregister` (category `other`, cache-TTL 10 minuten)
- **Tool**: `algoritmeregister_search`
- **Endpoints**: `POST https://algoritmes.overheid.nl/api/algoritme/NLD` (zoeken, JSON-body met `searchtext`, `organisation`, `include_children`, `status`, `publicationcategory`, `category`, `organisationtype`, `page`, `limit`), `/api/organisation/NLD` (organisaties op naam), `/api/organisation-relation/{org_id}` en `/api/organisation/{code}`, `/api/suggestion/NLD/{tekst}` (exacte treffers, om fuzzy resultaten te herkennen)
- **Auth**: geen (open API van het ministerie van BZK; OpenAPI op `https://algoritmes.overheid.nl/api/openapi.json`)
- **Gedrag**: het `organisation`-filter accepteert alleen het eigen `org_id` van het register (`gm0344`), dus een organisatienaam wordt eerst opgezocht; een niet-eenduidige naam levert kandidaten in plaats van resultaten. `limit` is maximaal 100 (hoger geeft HTTP 422). Zonder exacte treffers antwoordt het register met een fuzzy zoekopdracht die dat niet aangeeft; de connector stelt dat vast met de suggestie-endpoint en meldt het. Het register bevat alleen wat organisaties zelf publiceren.


## Nieuwe bronnen en tools (v0.4)

## Rechtspraak zoeken (rechtspraak_search_ecli)

- **Connector**: `rechtspraak` (category `semi_live`)
- **Tool**: `rechtspraak_search_ecli` (en de Rechtspraak-route van `nl_gov_ask`)
- **Endpoint**: `POST https://uitspraken.rechtspraak.nl/api/zoek` (JSON-body met `SearchTerms` op `AlleVelden`, `SortOrder`, het facet `DatumPublicatie` voor `date_filter`, `PublicatieStatus: AlleenGepubliceerd`), timeout 20 s
- **Auth**: geen. De connector stuurt de eigen User-Agent van de server (`nl-gov-mcp/…`)
- **Gedrag**: een zoekopdracht zonder treffers is een leeg resultaat met een link om zelf verder te zoeken. Een geweigerde of mislukte zoekopdracht (403, 5xx, timeout) is een fout (`http_error`, `timeout`, ...) met de zoekpagina van de website als alternatief, geen leeg resultaat. De tekst van een uitspraak komt uit de open data (`rechtspraak_uitspraak_get`, hieronder)

## Rechtspraak open data (uitspraak op ECLI)

- **Connector**: `rechtspraak` (category `semi_live`), dezelfde als `rechtspraak_search_ecli`
- **Tool**: `rechtspraak_uitspraak_get`
- **Endpoint**: `GET https://data.rechtspraak.nl/uitspraken/content?id=<ECLI>` (`Accept: application/xml`): één open-data-document met de metadata (RDF: instantie, data, zaaknummer, procedures, rechtsgebieden, relaties, wetsverwijzingen, vindplaatsen) en de tekst (`uitspraak` of `conclusie`, met secties, `role="beslissing"` waar Rechtspraak die markeert, en voetnoten). Tot ongeveer 1 MB voor een lange conclusie; timeout 30 s, één retry. Leesbare pagina: `https://uitspraken.rechtspraak.nl/details?id=<ECLI>`
- **Auth**: geen. **Limiet**: Rechtspraak vraagt de open-data-dienst met hooguit 10 verzoeken per seconde te bevragen; de tool doet één verzoek per aanroep en de connector-limiter houdt er hooguit drie tegelijk open
- **Gedrag**: een ECLI die Rechtspraak niet kent geeft HTTP 404 (leeg resultaat met uitleg). Een uitspraak kan geregistreerd zijn zonder gepubliceerde tekst (alleen metadata); tuchtrechtuitspraken staan er alleen met metadata in, met een deeplink naar tuchtrecht.overheid.nl. De tekst is zoals gepubliceerd (geanonimiseerd)

## Linked data (SPARQL): Kadaster BAG en RCE

- **Connectors**: `bag_linked_data`, `rce_linked_data`
- **Tools**: `bag_linked_data_select`, `rce_linked_data_select`
- **Endpoints**: BAG `https://api.labs.kadaster.nl/datasets/bag/lv/services/baglv/sparql` (Kadaster Labs, TriplyDB); RCE `https://api.linkeddata.cultureelerfgoed.nl/datasets/rce/cho/services/cho/sparql`. `GET ?query=…&format=application/sparql-results+json`, timeout 20 s, één retry
- **Auth**: geen
- **Let op**: Kadaster hernoemde de BAG-service rond 7 oktober 2026 van `default` naar `baglv`; de oude URL geeft 404 `{"message":"Service not found."}`. De huidige servicenaam staat in `GET https://api.labs.kadaster.nl/datasets/bag/lv/services`
- **Gedrag**: alleen read-only `SELECT` (zie `src/sources/sparql-linked-data.ts`), LIMIT hooguit 100; een geweigerde query is `invalid_input` zonder verzoek. Een fout van het endpoint (404, 5xx, timeout, netwerk) is een fout (`http_error`, `timeout`, ...), nooit een verzonnen rij

## Open Raadsinformatie (ORI / OpenBesluitvorming)

- **Connector**: `ori` (category `discovery`)
- **Tools**: `ori_search`, `ori_document_get` (en de ORI-route van `nl_gov_ask`)
- **Base**: `https://openraadsinformatie.nl` (ook bereikbaar als `openbesluitvorming.nl`); documentatie op `/docs/api` (bron: `/API.md`). Het oude Elasticsearch-endpoint `api.openraadsinformatie.nl/v1/elastic` (en `/v1/resolve/`) is sinds ten minste 18 nov 2026 onbereikbaar; de oude numerieke record-ids hebben geen tegenhanger
- **Endpoints**: `GET /api/search?query&organization&sort&dateFrom&dateTo&limit` (zoeken, timeout 20 s, één retry), `GET /api/entities/{entityId}` (één document, vergadering of motie; niet in de gedeelde HTTP-cache), `GET /api/sources` (organisatielijst voor `gemeente`, een dag in het geheugen). `/api/export/` wordt niet gebruikt
- **Auth**: geen. Rate limit 60 eenheden per minuut per client (een zoekopdracht met een woordgroep kost een eenheid per woord extra)
- **Geverifieerde eigenaardigheden** (19 nov 2026): `query` is vrije tekst, woorden worden geAND'd, "…" is een woordgroep; geen OR/NOT/prefix/any-modus, `"a b"~N` is een 400. `organization` neemt één hoofdlettergevoelige source key (onbekend = 400); er is geen filter op soort organisatie (een onbekende parameter wordt genegeerd). Het entity-id is `<type>:<leverancier>:<gemeente|provincie|waterschap>:<bron>:<id>`. `sortDate` is de vergaderdatum (bij registerstukken de registratiedatum) en kan in de toekomst liggen. `limit` max. 100; `totalCount` is vaak een schatting (`totalIsApproximate`). `markdownText` heeft geen paginagrenzen. Notubiz nest agendapunten (`agenda[].agenda_items[]`), anders dan de documentatie zegt. Een motie heeft `motion` (uitslag, `tally`, `votes` met `group_name`) en vaak ook `markdownText`
- **Gedrag**: syntax die het platform niet kent wordt weggehaald en gemeld; `bestuurslaag` zonder `gemeente` filtert één pagina van 100 treffers op het entity-id (gemeld, totaal onbekend); een gemeente zonder ORI-bron wordt niet gezocht (gemeld, met vergelijkbare namen). Een onbekend entity-id (404) of verwijderd stuk (410) is een leeg resultaat dat dat zegt; elke andere storing is een fout, nooit een verzonnen record. De tekst is ORI's automatische extractie; het bestand zelf is de bron

## WODC Repository (repository.wodc.nl)

- **Connector**: `wodc` (category `discovery`, 30 minuten cache)
- **Tools**: `wodc_search`, `wodc_document_get`
- **Platform**: DSpace 7 met open REST-API (`https://repository.wodc.nl/server/api`), geen key
- **Endpoints**: `GET /discover/search/objects` (zoeken: `query`, `dsoType=ITEM`, `f.dateIssued=[van TO tot],equals`, `f.series`, `f.project` en `f.author` met `,contains`, `sort` op `score` of `dc.date.issued`, `page` vanaf 0 en `size`), `GET /core/items/{uuid}` (met bundles en bitstreams), `GET /pid/find?id=hdl:<handle>` (handle → item), `GET /core/bitstreams/{uuid}/content` (bestanden en de tekstextractie)
- **Zoeken**: DSpace discovery (Solr) over de metadata én de volledige tekst; geen markeringen, dus een treffer kan overal in een rapport staan. Een `date_to` als maand wordt als laatste dag van die maand verstuurd (de repository leest een maand als de eerste dag)
- **Limieten**: hooguit 100 per pagina (DSpace-maximum); een pagina van 100 kost de repository enkele seconden, dus de tool vraagt nooit meer dan drie opeenvolgende pagina's en kiest de paginagrootte die het minste ophaalt. Timeout 15 s (tekst 20 s)
- **Tekst**: een item heeft een bundle ORIGINAL (de PDF's) en meestal een bundle TEXT met DSpace's eigen extractie per PDF (`<naam>.pdf.txt`), die stopt na 100.000 tekens. Voor meer leest de tool de PDF zelf (`utils/pdf-text.ts`, tot 200.000 tekens). Sommige items hebben geen bestanden (elders gepubliceerd) en linken naar de publicatie
- **Licentie**: de copyrightpagina van de WODC-website noemt CC0 voor de website; de items zelf hebben geen licentie (`dc.rights` ontbreekt), dus de tool claimt er geen en vermeldt dat in `access_note`

## Algemene Rekenkamer en SCP

- **Connectors**: `rekenkamer` en `scp` (category `semi_live`), elk een eigen circuit, los van `rijksoverheid`
- **Tools**: `rekenkamer_publicaties_search`, `scp_publicaties_search`
- **Endpoints**: `https://www.rekenkamer.nl/api/rss?query=<JSON>` en `https://www.scp.nl/api/rss?query=<JSON>`: hetzelfde RSS-platform als Rijksoverheid.nl (dat deze sites niet indexeert), met `resultSearchTerm` (server-side trefwoorden), het filter `content_type` = `pro:downloadDocument` (de documentpagina's: rapporten, brieven, studies; zonder dat filter komen vacatures, foutpagina's en de homepage mee) en `sort_date` voor de periode
- **Auth**: geen
- **Limieten**: hooguit 20 items per zoekvraag (RSS 20-cap), gerangschikt op relevantie, geen paginering; een volle feed betekent een onbekend totaal. Per item alleen titel, link, datum en teaser
- **Archief**: Rekenkamer tot in de jaren negentig; SCP vooral vanaf eind 2019

## Nieuwe bronnen: subsidies en financiering (oktober 2026)

De loketlaag van regelingen: welke er zijn, of ze open zijn, deadline, budget en doelgroep. De juridische tekst van een regeling staat al in CVDR, Officiële Bekendmakingen, BWB en EUR-Lex. Alle drie live geverifieerd op 15 oktober 2026.

## RVO — Subsidies en financiering (rvo.nl)

- **Connectors**: `rvo_subsidies` (open-data-API, category `discovery`) en `rvo_subsidies_pages` (de openbare pagina's voor status, periode en budget, category `semi_live`), elk een eigen circuit, zodat trage pagina's de API niet blokkeren
- **Tools**: `rvo_subsidies_search`, `rvo_subsidie_get`
- **Endpoints**: `GET https://www.rvo.nl/api/v1/opendata/subsidies?page=N` (kale JSON-array van 50, een lege array na de laatste pagina; HTTP 500 bij een negatieve pagina), `GET /api/v1/opendata/subsidies/<uuid>` (met `body`: de rich-text-blokken als HTML; een slug geeft 404), en de openbare pagina `https://www.rvo.nl/subsidies-financiering/<slug>`
- **Auth**: geen. De dataset 'subsidies-en-financiering-rvo-nl' is CC0; robots.txt staat `/subsidies-financiering` toe (op enkele TVL-`/aanvraag`-paden na)
- **Zoeken**: de API negeert elke zoek-, filter-, sorteer- en paginagrootteparameter (ruim 30 geprobeerd); de bron leest daarom de hele catalogus (28 pagina's, ongeveer 1.370 regels, waarvan ongeveer 1.095 subpagina's) en zoekt lokaal, 3 uur in het geheugen
- **Status, periode, budget**: niet in de API. Ze komen uit de paginagegevens die rvo.nl zelf in de HTML meestuurt (de Next.js flight payload: `subsidyStatus`, `startDate`, `endDate`, `budget`): officieel en openbaar, zonder account of key, maar geen gedocumenteerde API, dus een herontwerp van rvo.nl kan het breken (de status wordt dan 'onbekend' met de reden). Alleen de vier labels 'Open', 'Bijna open', 'Tijdelijk gesloten' en 'Gesloten voor aanvragen' zijn gezien (94 pagina's). Uit de lopende tekst wordt niets afgeleid. Toont de pagina alleen dagen (`disableTime`), dan hoort de laatste dag bij de periode ('tot 31 december' is tot en met)
- **Limieten**: hooguit 10 statuspagina's per zoekvraag, 40 met een statusfilter, en die binnen 10 s (een pagina die dan niet gelezen is: status 'onbekend', 'niet gelezen binnen de tijdslimiet'); drie verzoeken tegelijk; elk verzoek 10 s timeout met één herhaling; de catalogus laadt hooguit 20 s (lijstpagina's die dan niet binnen zijn tellen als ontbrekend, gemeld, en na 5 minuten opnieuw geladen). Zo duurt een koude zoekvraag ook bij een trage rvo.nl hooguit ongeveer 30 s (eens 89 s met de oude 20 s timeout en twee herhalingen per verzoek); normaal 6 tot 13 s koud, 1 ms warm (16 oktober 2026)
- **Cache**: lijst- en openbare pagina's gaan buiten de HTTP-cache om; de bron bewaart de catalogus 3 uur en status, periode en budget van een pagina 30 minuten (die kunnen dus tot 30 minuten oud zijn; het budget draagt zijn eigen datum `budget_date`)
- **Niet in de open data**: enkele grote regelingen hebben op rvo.nl een eigen pagina die de catalogus mist (`/subsidies-financiering/isde`, `/sde`, `/mit`, `/dei` geven HTTP 200, zonder status in hun paginagegevens; 15 oktober 2026). `rvo_subsidie_get` op zo'n slug zegt dat en geeft de link, met de treffers uit de catalogus

## NWO en ZonMw — calls en subsidierondes

- **Connectors**: `nwo_calls` (www.nwo.nl en de NWO-onderdelen regieorgaan-sia.nl, nko.nl, openscience.nl) en `zonmw_subsidies` (www.zonmw.nl), category `semi_live`, elk een eigen circuit
- **Tools**: `nl_onderzoek_calls_search`, `nl_onderzoek_call_get`
- **Endpoints**: `https://www.nwo.nl/calls?input=…&f[n]=calls_bw_call_status:<term>&page=N` (overzicht, 12 kaarten per pagina, statusfacet met aantallen) en `/calls/<slug>`; `https://www.zonmw.nl/nl/subsidies?input=…&sort_bef_combine=field_subsidy_date_end_DESC&page=N` (overzicht, 12 kaarten, op deadline gesorteerd), `/nl/subsidie/<slug>` en het statusblok `/nl/entity-date-status/<nid>/full`
- **Auth**: geen API; HTML van twee Drupal-sites, gelezen op stabiele classnamen. robots.txt: NWO en onderdelen `Crawl-delay: 3` (passend binnen hun limiet van 20 verzoeken per minuut) en alleen `/search` uitgesloten; ZonMw `Crawl-delay: 4` en facet-URL's (`?f[`) uitgesloten, dus het statusfacet van zonmw.nl wordt niet gebruikt (live gecontroleerd, 15 oktober 2026)
- **Crawl-delay**: wordt aangehouden: verzoeken aan nwo.nl (en de onderdelen samen) starten minstens 3 s na elkaar, aan zonmw.nl minstens 4 s, ook als ze tegelijk worden gestuurd (`crawlDelayMs` in `http.ts`, per proces; een antwoord uit de cache telt niet)
- **Limieten**: een ongecachte NWO-pagina kost 4 tot 20 s, dus hooguit 3 NWO-pagina's per zoekvraag (timeout 30 s, één retry); ZonMw antwoordt in ongeveer 0,1 s, maar door de crawl-delay kost elke volgende pagina 4 s, hooguit 8 pagina's. Een ZonMw-subsidiepagina met statusblok zijn twee verzoeken (ongeveer 4 s); de deadlinevraag van `nl_gov_ask` leest hooguit 3 NWO-callpagina's, 3 s na elkaar
- **Niet gedekt**: DUS-I (dus-i.nl): het overzicht is een A-Z-lijst zonder status, de status van een regeling staat alleen als vrije tekst in een updateblok; dat zou gokken zijn. De RSS-zoekfunctie van dus-i.nl werkt wel (zelfde platform als rijksoverheid.nl), maar geeft geen status

## EU Funding & Tenders Portal (Europese Commissie)

- **Connector**: `eu_funding` (category `semi_live`), voor de zoek- en de facet-endpoint
- **Tools**: `eu_funding_search`, `eu_funding_get`
- **Endpoints**: `POST https://api.tech.ec.europa.eu/search-api/prod/rest/search?apiKey=SEDIA&text=***&pageSize=…&pageNumber=…` en `POST …/rest/facet` (programmanamen)
- **Auth**: geen account; 'SEDIA' is de publieke sleutel die het portaal zelf meestuurt (in logs en foutmeldingen gemaskeerd)
- **Request**: `query`, `languages` en `sort` gaan als multipart-delen met type `application/json`; een JSON-body wordt stil genegeerd (alle 4,25 miljoen documenten). Codes: type 1 topic (subsidie of prijs), 2 extern beleid (PROSPECT), 8 cascade funding (0 aanbesteding, weggelaten); status 31094501/02/03 = forthcoming/open/closed. Datumfilters alleen in epoch-milliseconden
- **Limieten**: `pageSize` max 100, `pageNumber` vanaf 1, voorbij 10.000 resultaten `totalResults` 0. Gelijke sorteerwaarden schudden per verzoek, dus elke sortering eindigt op `identifier` en `callccm2Id`. Pagina's van 100 zijn 2 tot 4 MB (met HTML) en vallen buiten de cache (4 MB per item)
- **Index**: houdt verouderde kopieën van topics met een oude status; standaard worden calls zonder resterende deadline weggelaten en geteld. Een verouderde kopie met een deadline die nog komt blijft staan (15 oktober 2026: 1 van de 534, ERASMUS-EDU-2022-ECHE-CERT-FP: de kopie noemt 26 januari 2027, het actuele record heeft als laatste deadline 24 maart 2026); de samenvatting van zo'n record en `access_note` zeggen dat het een verouderde kopie is. Bedragen in EUR; een budgetregel kan door meer topics gedeeld worden en wordt dan als gedeelde pot gemeld, niet verdeeld
- **Transport**: `postForm` in `eu-funding.ts` doet zelf wat `http.ts` voor JSON doet (cache, circuit, slots, timeout, één retry, groottelimiet), omdat `http.ts` geen multipart verstuurt; `Retry-After` wordt niet gevolgd
