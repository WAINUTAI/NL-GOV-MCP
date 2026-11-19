import type {
  MCPErrorResponse,
  MCPRecord,
  MCPToolResponse,
  ToolResult,
} from "../types.js";
import { SourceRequestError } from "./http.js";

export function nowIso(): string {
  return new Date().toISOString();
}

export function successResponse(args: {
  summary: string;
  records: MCPRecord[];
  provenance: MCPToolResponse["provenance"];
  access_note?: string;
  failures?: MCPToolResponse["failures"];
  pagination?: MCPToolResponse["pagination"];
  output_format?: MCPToolResponse["output_format"];
  formatted_output?: MCPToolResponse["formatted_output"];
  verbose?: MCPToolResponse["verbose"];
}): MCPToolResponse {
  return {
    summary: args.summary,
    records: args.records,
    provenance: args.provenance,
    access_note: args.access_note,
    failures: args.failures,
    pagination: args.pagination,
    output_format: args.output_format,
    formatted_output: args.formatted_output,
    verbose: args.verbose,
  };
}

export function errorResponse(args: {
  error: MCPErrorResponse["error"];
  message: string;
  suggestion?: string;
  retry_after?: number;
  details?: Record<string, unknown>;
}): MCPErrorResponse {
  return {
    error: args.error,
    message: args.message,
    suggestion: args.suggestion,
    retry_after: args.retry_after,
    details: args.details,
  };
}

/**
 * A caller's argument that the server refuses: malformed, too long, out of range,
 * a combination that does not go together, or a name that matches no single entry
 * of the source's reference list. It is not a source failure, so trying again with
 * the same argument does not help: `suggestion` says what is accepted instead.
 * mapSourceError reports it as `invalid_input`. The per-source input errors extend
 * it; a document, address or page that the source looked up and did not find is
 * not one of these.
 */
export class InvalidInputError extends Error {
  constructor(
    message: string,
    readonly suggestion?: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "InvalidInputError";
  }
}

/** A refused argument as a tool result: `invalid_input` with its message, suggestion and details. */
export function invalidInputResponse(message: string, suggestion?: string, details?: Record<string, unknown>): MCPErrorResponse {
  return errorResponse({ error: "invalid_input", message, suggestion, details });
}

export function mapSourceError(
  error: unknown,
  sourceLabel: string,
  fallbackUrl?: string,
): MCPErrorResponse {
  if (error instanceof InvalidInputError) {
    return invalidInputResponse(error.message, error.suggestion, error.details);
  }

  if (error instanceof SourceRequestError) {
    if (error.code === "timeout") {
      return errorResponse({
        error: "timeout",
        message: `${sourceLabel} did not respond in time`,
        suggestion: fallbackUrl
          ? `Try again or visit ${fallbackUrl} directly`
          : "Try again with a narrower query",
        details: { endpoint: error.endpoint },
      });
    }

    // A rate limit or open circuit carries the source's own explanation when it has one
    // (e.g. that a 429 is the limit of its API key, not an outage): see SourceRequestError.hint.
    if (error.code === "rate_limited") {
      return errorResponse({
        error: "rate_limited",
        message: `${sourceLabel} rate limit reached${error.hint ? `: ${error.hint}` : ""}`,
        retry_after: error.retryAfter,
        suggestion: error.suggestion ?? "Try again later or narrow your query",
        details: { endpoint: error.endpoint, status: error.status },
      });
    }

    if (error.code === "malformed_response") {
      return errorResponse({
        error: "malformed_response",
        message: `${sourceLabel} returned malformed data`,
        suggestion: fallbackUrl
          ? `Try again or visit ${fallbackUrl} directly`
          : "Try again later",
        details: { endpoint: error.endpoint, status: error.status },
      });
    }

    if (error.code === "circuit_open") {
      return errorResponse({
        error: "circuit_open",
        message: `${sourceLabel} is temporarily unavailable (circuit open)${error.hint ? `: ${error.hint}` : ""}`,
        retry_after: error.retryAfter,
        suggestion: error.suggestion ?? "Try again after cooldown or narrow the query",
        details: { endpoint: error.endpoint, status: error.status },
      });
    }

    return errorResponse({
      error: "http_error",
      message: `${sourceLabel} request failed${
        error.status ? ` (HTTP ${error.status})` : ""
      }`,
      suggestion: fallbackUrl
        ? `Try again or visit ${fallbackUrl} directly`
        : "Try again later",
      details: { endpoint: error.endpoint, status: error.status },
    });
  }

  return errorResponse({
    error: "unexpected",
    message: error instanceof Error ? error.message : "Unexpected error",
    suggestion: fallbackUrl
      ? `Try again or visit ${fallbackUrl} directly`
      : "Try again later",
  });
}

export function toMcpToolPayload(result: ToolResult): {
  content: Array<{ type: "text"; text: string }>;
  structuredContent: Record<string, unknown>;
} {
  return {
    content: [{ type: "text", text: JSON.stringify(result) }],
    structuredContent: result as unknown as Record<string, unknown>,
  };
}
