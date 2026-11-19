import type { AppConfig } from "../types.js";
import { type RequestOptions, SourceRequestError, getJson } from "../utils/http.js";
import { InvalidInputError } from "../utils/response.js";

function normalize(value: unknown): string {
  return typeof value === "string" ? value.toLowerCase() : "";
}

const KNMI_KNOWN_DATASETS: Array<Record<string, unknown>> = [
  {
    datasetName: "10-minute-in-situ-meteorological-observations",
    version: "1.0",
    description: "10-minute in-situ meteorological observations (stations)",
  },
  {
    datasetName: "Actuele10mindataKNMIstations",
    version: "2",
    description: "10-minute in-situ meteorological observations (old dataset, no new files since 2025-10-02)",
  },
  {
    datasetName: "daggegevens_stations",
    version: "1",
    description: "Daily station weather data (historical)",
  },
  {
    datasetName: "uurgegevens_stations",
    version: "1",
    description: "Hourly station weather data",
  },
  {
    datasetName: "radar_reflectivity_composites",
    version: "1",
    description: "Radar reflectivity composites",
  },
  {
    datasetName: "waarschuwingen_nederland_48h",
    version: "1.0",
    description: "Weather warnings for the Netherlands (next 48 hours)",
  },
  {
    datasetName: "aardbevingen_nederland",
    version: "2",
    description: "Last 100 earthquakes in/around the Netherlands",
  },
];

/**
 * Resolve the correct dataset version from the known-dataset catalog by a
 * case-insensitive match on datasetName. Falls back to "1" when the dataset is
 * not in the catalog (best-effort default for the KNMI Open Data API).
 */
function resolveDatasetVersion(datasetName: string): string {
  const target = datasetName.toLowerCase();
  const match = KNMI_KNOWN_DATASETS.find(
    (entry) => String(entry.datasetName ?? "").toLowerCase() === target,
  );
  return match ? String(match.version ?? "1") : "1";
}

/**
 * A caller's value as exactly one URL path segment: "/", "?" and "#" are encoded,
 * and "." or ".." (which the URL parser would resolve away) are refused.
 */
function pathSegment(value: string, name: string): string {
  if (value === "" || value === "." || value === "..") {
    throw new InvalidInputError(
      `Ongeldige ${name} '${value}' voor de KNMI Open Data API`,
      "Geef datasetName en datasetVersion zoals knmi_datasets of knmi_search_datasets ze noemen (bijv. '10-minute-in-situ-meteorological-observations', versie '1.0') en een bestandsnaam uit knmi_latest_files; een lege waarde, '.' of '..' wordt geweigerd.",
    );
  }
  return encodeURIComponent(value);
}

const KNMI_KEY_SUGGESTION =
  "Vraag een eigen gratis API-sleutel aan (een 'registered' key) op https://developer.dataplatform.knmi.nl/open-data-api en zet die in KNMI_API_KEY; probeer het anders later opnieuw.";
const KNMI_SHARED_KEY_NOTE =
  "De anonieme sleutel die KNMI openbaar publiceert, wordt door iedereen gedeeld en zit daardoor snel op zijn limiet; een eigen gratis sleutel lost dat op.";

/** When KNMI last answered 429 and when it last answered fine (epoch ms); per process, as the circuit breaker. */
let lastKeyLimitAt = 0;
let lastSuccessAt = 0;

/**
 * A KNMI rate limit or open circuit with the explanation a user needs: a 429 is the
 * limit of the API key, mostly the shared anonymous one, not an outage of KNMI. The
 * circuit that a run of 429s opens (every KNMI tool, for the cooldown) is explained
 * the same way when a 429 came after the last success. Other errors pass unchanged.
 */
export function explainKnmiError(error: unknown): unknown {
  if (!(error instanceof SourceRequestError)) return error;
  const keyLimit = error.code === "rate_limited" && error.status === 429;
  if (keyLimit) lastKeyLimitAt = Date.now();
  if (!keyLimit && error.code !== "circuit_open") return error;

  const hint = keyLimit
    ? `de KNMI-limiet voor deze API-sleutel (KNMI_API_KEY) is bereikt (HTTP 429); KNMI zelf werkt. ${KNMI_SHARED_KEY_NOTE}`
    : lastKeyLimitAt > lastSuccessAt
      ? `na herhaalde HTTP 429-antwoorden gaan er even geen KNMI-aanvragen uit. De KNMI-limiet voor deze API-sleutel (KNMI_API_KEY) is bereikt; KNMI zelf werkt. ${KNMI_SHARED_KEY_NOTE}`
      : `na herhaalde fouten gaan er even geen KNMI-aanvragen uit. Was dat HTTP 429, dan is de KNMI-limiet voor deze API-sleutel (KNMI_API_KEY) bereikt. ${KNMI_SHARED_KEY_NOTE}`;
  return new SourceRequestError({
    message: error.message,
    endpoint: error.endpoint,
    code: error.code,
    status: error.status,
    retryAfter: error.retryAfter,
    hint,
    suggestion: KNMI_KEY_SUGGESTION,
  });
}

/** Forgets the remembered 429; for test isolation. */
export function resetKnmiKeyLimitState(): void {
  lastKeyLimitAt = 0;
  lastSuccessAt = 0;
}

export class KnmiSource {
  constructor(private readonly config: AppConfig, private readonly apiKey: string) {}

  private headers() {
    return { Authorization: this.apiKey };
  }

  /** getJson to KNMI, with a rate limit or open circuit explained (see explainKnmiError). */
  private async get<T>(endpoint: string, options: RequestOptions) {
    try {
      const out = await getJson<T>(endpoint, options);
      lastSuccessAt = Date.now();
      return out;
    } catch (error) {
      throw explainKnmiError(error);
    }
  }

  /**
   * The curated catalogue, served without contacting KNMI.
   *
   * That is not a shortcut: the open-data API exposes no dataset-listing
   * endpoint at all — `/open-data/v1/datasets` answers 404 ("HTTP method/URL
   * path not found"), only per-dataset file listings exist. So this list is the
   * only catalogue available.
   *
   * The note matters because this tool succeeds whether or not KNMI access
   * works. Without it a green result here reads as "KNMI is reachable", while
   * the tools that do call KNMI may be failing on an expired key or a rate
   * limit. Use knmi_latest_files to actually exercise the API.
   */
  async datasets() {
    return {
      items: KNMI_KNOWN_DATASETS,
      endpoint: "https://developer.dataplatform.knmi.nl/open-data-api (known dataset catalog)",
      params: {},
      access_note:
        "Samengestelde cataloguslijst uit deze server; KNMI wordt hiervoor niet bevraagd (de open-data API heeft geen dataset-overzicht endpoint). Een resultaat hier zegt dus niets over of je KNMI_API_KEY werkt — gebruik daarvoor knmi_latest_files.",
    };
  }

  async searchDatasets(query?: string) {
    const out = await this.datasets();
    const q = (query ?? "").trim().toLowerCase();
    const items = q
      ? out.items.filter((x) => {
          const hay = `${normalize(x.name)} ${normalize(x.datasetName)} ${normalize(x.description)}`;
          return q.split(/\s+/).filter(Boolean).every((t) => hay.includes(t));
        })
      : out.items;

    return {
      items,
      endpoint: out.endpoint,
      params: { query: query ?? "" },
      access_note: out.access_note,
    };
  }

  async latestFiles(datasetName: string, datasetVersion: string | undefined, top: number) {
    const version = datasetVersion || resolveDatasetVersion(datasetName);
    const endpoint = `${this.config.endpoints.knmi}/datasets/${pathSegment(datasetName, "datasetName")}/versions/${pathSegment(version, "datasetVersion")}/files`;
    // Newest first: without orderBy/sorting the API lists by filename ascending, i.e. the oldest files.
    const params = { maxKeys: String(top), orderBy: "created", sorting: "desc" };
    const { data, meta } = await this.get<Record<string, unknown>>(endpoint, {
      query: params,
      headers: this.headers(),
    });
    const items = (data.files as Array<Record<string, unknown>> | undefined) ?? [];
    return { items, endpoint: meta.url, params };
  }

  async fileDownloadUrl(datasetName: string, datasetVersion: string, filename: string) {
    const endpoint = `${this.config.endpoints.knmi}/datasets/${pathSegment(datasetName, "datasetName")}/versions/${pathSegment(datasetVersion, "datasetVersion")}/files/${pathSegment(filename, "filename")}/url`;
    const { data, meta } = await this.get<Record<string, unknown>>(endpoint, {
      headers: this.headers(),
    });

    return {
      item: {
        datasetName,
        datasetVersion,
        filename,
        temporaryDownloadUrl: data.temporaryDownloadUrl,
      },
      endpoint: meta.url,
      params: { datasetName, datasetVersion, filename },
    };
  }

  async latestObservations(top = 20) {
    // Actuele10mindataKNMIstations (v2) has had no new files since 2025-10-02; this dataset has them.
    return this.latestFiles("10-minute-in-situ-meteorological-observations", "1.0", top);
  }

  private async discoverByTerms(terms: string[]): Promise<Array<{ datasetName: string; version: string }>> {
    const out = await this.datasets();
    const found = out.items
      .map((x) => ({
        datasetName: String(x.datasetName ?? x.name ?? ""),
        version: String(x.version ?? "1"),
        text: `${normalize(x.datasetName)} ${normalize(x.name)} ${normalize(x.description)}`,
      }))
      .filter((x) => x.datasetName && terms.some((t) => x.text.includes(t)));

    return found.map(({ datasetName, version }) => ({ datasetName, version }));
  }

  /**
   * The newest files of the first candidate dataset that exists. Only a 404 (no such dataset or
   * version) moves on to the next candidate; any other failure (a rate limit is on the key, not the
   * dataset) is thrown at once, and so is the last 404 when no candidate exists: never "0 files".
   */
  private async firstWorkingDataset(
    candidates: Array<{ datasetName: string; version: string }>,
    top: number,
  ) {
    const unique = candidates.filter((c, i) => candidates.findIndex((d) => d.datasetName === c.datasetName && d.version === c.version) === i);
    let lastError: unknown;
    for (const c of unique) {
      try {
        return await this.latestFiles(c.datasetName, c.version, top);
      } catch (error) {
        if (!(error instanceof SourceRequestError && error.status === 404)) throw error;
        lastError = error;
      }
    }
    throw lastError;
  }

  async warnings(top = 20) {
    const discovered = await this.discoverByTerms(["waarschu", "warning", "alert"]);
    return this.firstWorkingDataset(
      [
        { datasetName: "waarschuwingen_nederland_48h", version: "1.0" },
        { datasetName: "potential_weather_warnings_upcoming_week", version: "1" },
        ...discovered,
      ],
      top,
    );
  }

  async earthquakes(top = 20) {
    const discovered = await this.discoverByTerms(["seismo", "earthquake", "aardbeving"]);
    return this.firstWorkingDataset(
      [
        { datasetName: "aardbevingen_nederland", version: "2" },
        { datasetName: "aardbevingen_catalogus", version: "1" },
        ...discovered,
      ],
      top,
    );
  }
}
