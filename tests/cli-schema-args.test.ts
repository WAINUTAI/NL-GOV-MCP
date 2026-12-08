import { describe, expect, it } from "vitest";
import { parseCommandLine } from "../src/cli/args.js";
import { CliError } from "../src/cli/errors.js";
import { firstSentence } from "../src/cli/output.js";
import { closestMatches, describeParams, exampleCall, flagFor, parseToolArgs, resolveParamName, type ToolInputSchema } from "../src/cli/schema-args.js";

const schema: ToolInputSchema = {
  type: "object",
  properties: {
    query: { type: "string", maxLength: 200 },
    top: { type: "integer", minimum: 1, maximum: 200, default: 10 },
    ratio: { type: "number" },
    dryRun: { type: "boolean", default: false },
    include_text: { type: "boolean" },
    reference_now: { type: "string" },
    outputFormat: { type: "string", enum: ["json", "csv", "markdown_table"], default: "json" },
    tags: { type: "array", items: { type: "string" } },
    years: { type: "array", items: { type: "integer" } },
    kinds: { type: "array", items: { type: "string", enum: ["a", "b"] } },
    filters: { type: "object", additionalProperties: { type: "string" } },
    debat_id: { anyOf: [{ type: "string" }, { type: "number" }] },
    bbox_rd: { anyOf: [{ type: "array", items: { type: "number" } }, { type: "string" }] },
    page: { anyOf: [{ type: "integer" }, { type: "number" }] },
  },
  required: ["query"],
};

const parse = (tokens: string[], base?: Record<string, unknown>) => parseToolArgs(tokens, schema, { toolName: "demo_search", base });

function usageMessage(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(CliError);
    expect((error as CliError).exitCode).toBe(2);
    return (error as CliError).message;
  }
  throw new Error("expected a usage error");
}

describe("flag names", () => {
  it("maps exact, kebab->snake and kebab->camel names", () => {
    const props = schema.properties ?? {};
    expect(resolveParamName("query", props)).toBe("query");
    expect(resolveParamName("dryRun", props)).toBe("dryRun");
    expect(resolveParamName("dry-run", props)).toBe("dryRun");
    expect(resolveParamName("reference-now", props)).toBe("reference_now");
    expect(resolveParamName("output-format", props)).toBe("outputFormat");
    expect(resolveParamName("nope", props)).toBeUndefined();
    expect(flagFor("outputFormat", props)).toBe("output-format");
    expect(flagFor("include_text", props)).toBe("include-text");
  });

  it("prefers the snake_case property when both spellings exist", () => {
    const props = { publicatieId: { type: "string" }, publicatie_id: { type: "string" } };
    expect(resolveParamName("publicatie-id", props)).toBe("publicatie_id");
    expect(resolveParamName("publicatieId", props)).toBe("publicatieId");
  });
});

describe("coercion", () => {
  it("coerces strings, integers, numbers and booleans", () => {
    expect(parse(["--query", "huurrecht", "--top", "5", "--ratio", "0.5", "--dry-run", "--include-text=false"])).toEqual({
      query: "huurrecht",
      top: 5,
      ratio: 0.5,
      dryRun: true,
      include_text: false,
    });
    expect(parse(["--query=a=b"])).toEqual({ query: "a=b" });
    expect(parse(["--query", "x", "--no-dry-run"])).toEqual({ query: "x", dryRun: false });
    expect(parse(["--query", "x", "--dry-run", "false"])).toEqual({ query: "x", dryRun: false });
  });

  it("rejects bad numbers", () => {
    expect(usageMessage(() => parse(["--query", "x", "--top", "abc"]))).toMatch(/whole number/);
    expect(usageMessage(() => parse(["--query", "x", "--top", "2.5"]))).toMatch(/whole number/);
    expect(usageMessage(() => parse(["--query", "x", "--ratio", "NaN"]))).toMatch(/a number/);
    expect(usageMessage(() => parse(["--query", "x", "--ratio", ""]))).toMatch(/a number/);
    expect(usageMessage(() => parse(["--query", "x", "--dry-run=yes"]))).toMatch(/true or false/);
  });

  it("accepts negative numbers as values", () => {
    expect(parse(["--query", "x", "--ratio", "-1.5"])).toMatchObject({ ratio: -1.5 });
  });

  it("builds arrays from repeated flags or a JSON array", () => {
    expect(parse(["--query", "x", "--tags", "a", "--tags", "b"])).toMatchObject({ tags: ["a", "b"] });
    expect(parse(["--query", "x", "--tags", '["a","b"]'])).toMatchObject({ tags: ["a", "b"] });
    expect(parse(["--query", "x", "--years", "2020", "--years", "2021"])).toMatchObject({ years: [2020, 2021] });
    expect(usageMessage(() => parse(["--query", "x", "--years", "twenty"]))).toMatch(/whole number/);
  });

  it("parses objects and unions as JSON when they start with { or [, else keeps a string", () => {
    expect(parse(["--query", "x", "--filters", '{"Perioden":"2024JJ00"}'])).toMatchObject({ filters: { Perioden: "2024JJ00" } });
    expect(parse(["--query", "x", "--debat-id", "312905"])).toMatchObject({ debat_id: "312905" });
    expect(parse(["--query", "x", "--bbox-rd", "[1,2,3,4]"])).toMatchObject({ bbox_rd: [1, 2, 3, 4] });
    expect(parse(["--query", "x", "--bbox-rd", "1,2,3,4"])).toMatchObject({ bbox_rd: "1,2,3,4" });
    expect(parse(["--query", "x", "--page", "3"])).toMatchObject({ page: 3 });
    expect(usageMessage(() => parse(["--query", "x", "--filters", "{broken"]))).toMatch(/not valid JSON/);
  });

  it("checks enum values client-side and lists the allowed ones", () => {
    expect(parse(["--query", "x", "--output-format", "csv"])).toMatchObject({ outputFormat: "csv" });
    expect(usageMessage(() => parse(["--query", "x", "--output-format", "xml"]))).toMatch(/one of: json, csv, markdown_table/);
    expect(usageMessage(() => parse(["--query", "x", "--kinds", "c"]))).toMatch(/one of: a, b/);
    expect(usageMessage(() => parse(["--query", "x", "--kinds", '["a","z"]']))).toMatch(/one of: a, b/);
  });
});

describe("errors and --args", () => {
  it("suggests the closest parameters for an unknown flag", () => {
    const message = usageMessage(() => parse(["--qurey", "x"]));
    expect(message).toMatch(/Unknown parameter --qurey for demo_search/);
    expect(message).toMatch(/Did you mean --query\?/);
    expect(usageMessage(() => parse(["--query", "x", "--dryrun"]))).toMatch(/--dry-run/);
  });

  it("names missing required parameters", () => {
    expect(usageMessage(() => parse(["--top", "3"]))).toMatch(/Missing required parameter for demo_search: --query/);
  });

  it("rejects positionals, a missing value and a repeated scalar", () => {
    expect(usageMessage(() => parse(["huurrecht"]))).toMatch(/Unexpected argument/);
    expect(usageMessage(() => parse(["--query"]))).toMatch(/needs a value/);
    expect(usageMessage(() => parse(["--query", "--top", "3"]))).toMatch(/needs a value/);
    expect(usageMessage(() => parse(["--query", "a", "--query", "b"]))).toMatch(/more than once/);
  });

  it("merges --args under the flags, flags winning", () => {
    expect(parse(["--top", "3"], { query: "from-args", top: 50, extra: true })).toEqual({ query: "from-args", top: 3, extra: true });
    expect(parse([], { query: "only-args" })).toEqual({ query: "only-args" });
    expect(usageMessage(() => parse([], { query: "x", outputFormat: "xml" }))).toMatch(/--args: outputFormat must be one of/);
  });
});

describe("help data", () => {
  it("lists parameters required first, with types, defaults and enums", () => {
    const params = describeParams(schema);
    expect(params[0]).toMatchObject({ name: "query", flag: "query", required: true, type: "string" });
    expect(params.find((p) => p.name === "top")).toMatchObject({ type: "integer", default: 10, range: "1..200" });
    expect(params.find((p) => p.name === "outputFormat")).toMatchObject({ flag: "output-format", enum: ["json", "csv", "markdown_table"] });
    expect(params.find((p) => p.name === "debat_id")?.type).toBe("string|number");
    expect(exampleCall("demo_search", schema)).toBe('nlgov call demo_search --query "<query>"');
  });

  it("finds close names and first sentences", () => {
    expect(closestMatches("nl_gov_aks", ["nl_gov_ask", "cbs_tables_search"])).toEqual(["nl_gov_ask"]);
    expect(firstSentence("Search tables, e.g. 'bevolking'. Then more.")).toBe("Search tables, e.g. 'bevolking'.");
    expect(firstSentence("Get a dataset from data.overheid.nl by ID. Second.")).toBe("Get a dataset from data.overheid.nl by ID.");
  });
});

describe("command line", () => {
  it("reads global flags anywhere except after call <tool>", () => {
    const a = parseCommandLine(["tools", "--json", "cbs", "--timeout", "5"]);
    expect(a.command).toBe("tools");
    expect(a.rest).toEqual(["cbs"]);
    expect(a.globals).toMatchObject({ json: true, timeout: 5 });

    const b = parseCommandLine(["--url", "https://mcp.example.org/mcp", "call", "demo", "--url", "https://example.org/x", "--verbose", "--json"]);
    expect(b.globals.url).toBe("https://mcp.example.org/mcp");
    expect(b.globals.verbose).toBe(false);
    expect(b.globals.json).toBe(true);
    expect(b.rest).toEqual(["demo", "--url", "https://example.org/x", "--verbose"]);
  });

  it("rejects a bad timeout and a value flag without a value", () => {
    expect(() => parseCommandLine(["--timeout", "0", "tools"])).toThrow(CliError);
    // Above 2^31-1 ms Node's setTimeout fires after 1 ms; below 1 ms it rounds to 0.
    expect(() => parseCommandLine(["--timeout", "9999999", "tools"])).toThrow(/from 0.001 to 2147483/);
    expect(() => parseCommandLine(["--timeout", "0.0001", "tools"])).toThrow(CliError);
    expect(parseCommandLine(["--timeout", "2147483", "tools"]).globals.timeout).toBe(2147483);
    expect(() => parseCommandLine(["tools", "--url"])).toThrow(/needs a value/);
  });
});
