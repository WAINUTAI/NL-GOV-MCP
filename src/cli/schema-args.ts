import { usageError } from "./errors.js";

/** The parts of a tool's JSON Schema (as tools/list sends it) the CLI reads. */
export interface JsonSchemaProp {
  type?: string | string[];
  enum?: unknown[];
  default?: unknown;
  description?: string;
  items?: JsonSchemaProp;
  anyOf?: JsonSchemaProp[];
  oneOf?: JsonSchemaProp[];
  minimum?: number;
  maximum?: number;
  /** Other keywords (maxLength, pattern, ...) pass through unread. */
  [keyword: string]: unknown;
}

export interface ToolInputSchema {
  type?: string;
  properties?: Record<string, JsonSchemaProp>;
  required?: string[];
}

type Kind = "string" | "integer" | "number" | "boolean" | "array" | "union" | "other";

function baseType(prop: JsonSchemaProp): string | undefined {
  if (Array.isArray(prop.type)) return prop.type.find((t) => t !== "null");
  return prop.type;
}

export function kindOf(prop: JsonSchemaProp): Kind {
  const type = baseType(prop);
  if (type === "string" || type === "integer" || type === "number" || type === "boolean" || type === "array") return type;
  if (prop.anyOf || prop.oneOf) return "union";
  if (!type && Array.isArray(prop.enum) && prop.enum.every((v) => typeof v === "string")) return "string";
  return "other";
}

export function camelToKebab(name: string): string {
  return name.replace(/([a-z0-9])([A-Z])/g, "$1-$2").replace(/_/g, "-").toLowerCase();
}

const kebabToSnake = (flag: string): string => flag.replace(/-/g, "_");
const kebabToCamel = (flag: string): string => flag.replace(/-([a-z0-9])/g, (_, c: string) => c.toUpperCase());

/** Map a flag name to a schema property: exact first, then kebab->snake, then kebab->camel. */
export function resolveParamName(flag: string, properties: Record<string, JsonSchemaProp>): string | undefined {
  for (const candidate of [flag, kebabToSnake(flag), kebabToCamel(flag)]) {
    if (Object.hasOwn(properties, candidate)) return candidate;
  }
  return undefined;
}

/** The flag shown in help: kebab-case when it maps back to the property, else the exact name. */
export function flagFor(name: string, properties: Record<string, JsonSchemaProp>): string {
  const kebab = camelToKebab(name);
  return resolveParamName(kebab, properties) === name ? kebab : name;
}

function levenshtein(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return row[b.length];
}

/** Up to three candidates close to `input` (edit distance on names without case, '-' and '_'), closest first. */
export function closestMatches(input: string, candidates: string[], max = 3): string[] {
  const norm = (s: string): string => s.toLowerCase().replace(/[-_]/g, "");
  const target = norm(input);
  return candidates
    .map((candidate) => {
      const c = norm(candidate);
      const distance = levenshtein(target, c);
      const contains = target.length >= 3 && (c.includes(target) || target.includes(c));
      return { candidate, score: contains ? Math.min(distance, 1) : distance };
    })
    .filter(({ score }) => score <= Math.max(2, Math.floor(target.length / 3)))
    .sort((a, b) => a.score - b.score || a.candidate.localeCompare(b.candidate))
    .slice(0, max)
    .map(({ candidate }) => candidate);
}

function parseJson(flag: string, raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    throw usageError(`--${flag}: not valid JSON: ${raw.length > 60 ? `${raw.slice(0, 60)}...` : raw}`);
  }
}

function coerceBoolean(flag: string, raw: string): boolean {
  if (raw === "true") return true;
  if (raw === "false") return false;
  throw usageError(`--${flag} takes true or false, not "${raw}".`);
}

/** Convert one flag value by the property's JSON Schema type. */
export function coerceValue(flag: string, raw: string, prop: JsonSchemaProp): unknown {
  const kind = kindOf(prop);
  let value: unknown;
  switch (kind) {
    case "string":
      value = raw;
      break;
    case "integer": {
      if (!/^[-+]?\d+$/.test(raw.trim()) || !Number.isSafeInteger(Number(raw))) {
        throw usageError(`--${flag} takes a whole number, not "${raw}".`);
      }
      value = Number(raw);
      break;
    }
    case "number": {
      const n = Number(raw);
      if (raw.trim() === "" || !Number.isFinite(n)) throw usageError(`--${flag} takes a number, not "${raw}".`);
      value = n;
      break;
    }
    case "boolean":
      value = coerceBoolean(flag, raw);
      break;
    case "array": {
      if (raw.trimStart().startsWith("[")) {
        const parsed = parseJson(flag, raw);
        if (!Array.isArray(parsed)) throw usageError(`--${flag} takes a JSON array.`);
        return parsed;
      }
      return [coerceValue(flag, raw, prop.items ?? {})];
    }
    case "union": {
      const branches = (prop.anyOf ?? prop.oneOf ?? []).map(kindOf);
      const trimmed = raw.trimStart();
      if (trimmed.startsWith("{") || trimmed.startsWith("[")) return parseJson(flag, raw);
      // Without a string branch a number or boolean is the only thing that can fit.
      if (!branches.includes("string")) {
        if ((branches.includes("integer") || branches.includes("number")) && raw.trim() !== "" && Number.isFinite(Number(raw))) {
          return Number(raw);
        }
        if (branches.includes("boolean") && (raw === "true" || raw === "false")) return raw === "true";
      }
      value = raw;
      break;
    }
    default: {
      const trimmed = raw.trimStart();
      value = trimmed.startsWith("{") || trimmed.startsWith("[") ? parseJson(flag, raw) : raw;
    }
  }
  checkEnum(flag, value, prop);
  return value;
}

function checkEnum(flag: string, value: unknown, prop: JsonSchemaProp): void {
  if (!Array.isArray(prop.enum)) return;
  if (!prop.enum.includes(value)) {
    throw usageError(`--${flag} must be one of: ${prop.enum.map(String).join(", ")} (got "${String(value)}").`);
  }
}

export interface ParseToolArgsOptions {
  toolName: string;
  /** Parsed --args object; flags override its keys. */
  base?: Record<string, unknown>;
}

/**
 * Turn `--param value` tokens into tool arguments by the tool's inputSchema.
 * Unknown flags and missing required parameters are usage errors that name
 * the closest parameters.
 */
export function parseToolArgs(tokens: string[], schema: ToolInputSchema, options: ParseToolArgsOptions): Record<string, unknown> {
  const properties = schema.properties ?? {};
  const fromFlags: Record<string, unknown> = {};
  const seen = new Set<string>();
  const helpRef = `run nlgov help ${options.toolName} for its parameters`;

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (!token.startsWith("--") || token === "--") {
      throw usageError(`Unexpected argument "${token}": parameters are passed as --name value (${helpRef}).`);
    }
    const eq = token.indexOf("=");
    const flag = eq === -1 ? token.slice(2) : token.slice(2, eq);
    let inline = eq === -1 ? undefined : token.slice(eq + 1);

    let name = resolveParamName(flag, properties);
    let negated = false;
    if (!name && flag.startsWith("no-")) {
      const positive = resolveParamName(flag.slice(3), properties);
      if (positive && kindOf(properties[positive]) === "boolean") {
        if (inline !== undefined) throw usageError(`--${flag} takes no value.`);
        name = positive;
        negated = true;
      }
    }
    if (!name) {
      const names = Object.keys(properties).map((p) => flagFor(p, properties));
      const close = closestMatches(flag, names);
      const hint = close.length > 0 ? ` Did you mean ${close.map((c) => `--${c}`).join(", ")}?` : "";
      throw usageError(`Unknown parameter --${flag} for ${options.toolName}.${hint} (${helpRef})`);
    }
    const prop = properties[name];
    const kind = kindOf(prop);

    if (kind === "boolean") {
      let value: boolean;
      if (negated) value = false;
      else if (inline !== undefined) value = coerceBoolean(flag, inline);
      else if (tokens[i + 1] === "true" || tokens[i + 1] === "false") value = tokens[++i] === "true";
      else value = true;
      if (seen.has(name)) throw usageError(`--${flag} is given more than once.`);
      seen.add(name);
      fromFlags[name] = value;
      continue;
    }

    if (inline === undefined) {
      const next = tokens[i + 1];
      // A value may start with '-' (a negative number); only another --flag ends it.
      if (next === undefined || (next.startsWith("--") && next !== "--")) {
        throw usageError(`--${flag} needs a value.`);
      }
      inline = next;
      i++;
    }

    if (kind === "array") {
      const items = coerceValue(flag, inline, prop) as unknown[];
      const current = (fromFlags[name] as unknown[] | undefined) ?? [];
      for (const item of items) checkEnum(flag, item, prop.items ?? {});
      fromFlags[name] = [...current, ...items];
      seen.add(name);
      continue;
    }
    if (seen.has(name)) throw usageError(`--${flag} is given more than once.`);
    seen.add(name);
    fromFlags[name] = coerceValue(flag, inline, prop);
  }

  const args = { ...(options.base ?? {}), ...fromFlags };
  for (const [name, value] of Object.entries(options.base ?? {})) {
    if (Object.hasOwn(fromFlags, name) || !Object.hasOwn(properties, name)) continue;
    const prop = properties[name];
    if (Array.isArray(prop.enum) && !prop.enum.includes(value)) {
      throw usageError(`--args: ${name} must be one of: ${prop.enum.map(String).join(", ")}.`);
    }
  }
  const missing = (schema.required ?? []).filter((name) => args[name] === undefined);
  if (missing.length > 0) {
    throw usageError(
      `Missing required parameter${missing.length > 1 ? "s" : ""} for ${options.toolName}: ` +
        `${missing.map((m) => `--${flagFor(m, properties)}`).join(", ")} (${helpRef}).`,
    );
  }
  return args;
}

export interface ParamInfo {
  name: string;
  flag: string;
  type: string;
  required: boolean;
  default?: unknown;
  enum?: unknown[];
  description?: string;
  range?: string;
}

function typeLabel(prop: JsonSchemaProp): string {
  const kind = kindOf(prop);
  if (kind === "array") return `${prop.items ? typeLabel(prop.items) : "value"}[]`;
  if (kind === "union") {
    const labels = [...new Set((prop.anyOf ?? prop.oneOf ?? []).map(typeLabel))];
    return labels.join("|");
  }
  if (kind === "other") return baseType(prop) ?? "json";
  return kind;
}

/** Parameters of a tool as help lists them, required first, then in schema order. */
export function describeParams(schema: ToolInputSchema): ParamInfo[] {
  const properties = schema.properties ?? {};
  const required = new Set(schema.required ?? []);
  const params = Object.entries(properties).map(([name, prop]): ParamInfo => {
    const range =
      typeof prop.minimum === "number" || typeof prop.maximum === "number"
        ? `${prop.minimum ?? ""}..${typeof prop.maximum === "number" && prop.maximum < Number.MAX_SAFE_INTEGER ? prop.maximum : ""}`
        : undefined;
    return {
      name,
      flag: flagFor(name, properties),
      type: typeLabel(prop),
      required: required.has(name),
      default: prop.default,
      enum: prop.enum ?? prop.items?.enum,
      description: prop.description,
      range: range === ".." || range === "0.." ? undefined : range,
    };
  });
  return [...params.filter((p) => p.required), ...params.filter((p) => !p.required)];
}

/** A copy-paste example call with the required parameters filled with placeholders. */
export function exampleCall(toolName: string, schema: ToolInputSchema): string {
  const params = describeParams(schema).filter((p) => p.required);
  const parts = [`nlgov call ${toolName}`];
  for (const p of params) {
    let placeholder: string;
    if (p.enum && p.enum.length > 0) placeholder = String(p.enum[0]);
    else if (p.type === "integer" || p.type === "number") placeholder = String(p.default ?? 10);
    else if (p.type === "boolean") {
      parts.push(`--${p.flag}`);
      continue;
    } else placeholder = `"<${p.name}>"`;
    parts.push(`--${p.flag} ${placeholder}`);
  }
  return parts.join(" ");
}
