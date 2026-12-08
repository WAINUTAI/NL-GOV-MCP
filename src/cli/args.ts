import { parseArgs, type ParseArgsConfig } from "node:util";
import { usageError } from "./errors.js";

export interface GlobalOptions {
  url?: string;
  profile?: string;
  key?: string;
  envFile?: string;
  /** Seconds per request. */
  timeout: number;
  json: boolean;
  quiet: boolean;
  verbose: boolean;
  version: boolean;
  help: boolean;
}

export interface ParsedCommandLine {
  globals: GlobalOptions;
  command?: string;
  /** Tokens for the command, in order, without the global flags. */
  rest: string[];
}

export const DEFAULT_TIMEOUT_SECONDS = 120;

const VALUE_FLAGS: Record<string, keyof GlobalOptions> = {
  url: "url",
  profile: "profile",
  key: "key",
  dotenv: "envFile",
  // Alias. Node itself checks a file named after --env-file, even after the
  // script path, and exits 9 when it is missing, so --dotenv is the documented name.
  "env-file": "envFile",
  timeout: "timeout",
};
const BOOLEAN_FLAGS: Record<string, keyof GlobalOptions> = {
  json: "json",
  quiet: "quiet",
  verbose: "verbose",
  version: "version",
  help: "help",
};

/** Names of the global flags, for "did you mean" suggestions. */
export const GLOBAL_FLAG_NAMES: readonly string[] = [...Object.keys(VALUE_FLAGS), ...Object.keys(BOOLEAN_FLAGS)].filter((n) => n !== "env-file");

/**
 * Flags the CLI still reads after `call <tool>`; every other flag there is a tool
 * parameter. No tool uses these names (--url and --verbose are tool parameters).
 */
export const CALL_RESERVED_FLAGS = new Set(["json", "args", "help", "quiet", "timeout"]);

/** setTimeout holds a signed 32-bit number of ms; above that Node fires after 1 ms. */
export const MAX_TIMEOUT_SECONDS = 2_147_483;
const MIN_TIMEOUT_SECONDS = 0.001;

function parseTimeout(raw: string): number {
  const seconds = Number(raw);
  if (raw.trim() === "" || !Number.isFinite(seconds) || seconds < MIN_TIMEOUT_SECONDS || seconds > MAX_TIMEOUT_SECONDS) {
    throw usageError(`--timeout takes a number of seconds from ${MIN_TIMEOUT_SECONDS} to ${MAX_TIMEOUT_SECONDS}, not "${raw}".`);
  }
  return seconds;
}

/**
 * Split argv into global flags, the command and the command's own tokens.
 * Global flags may stand anywhere, except after `call <tool>`: there tool
 * parameters such as --url or --verbose belong to the tool, so the target flags
 * go before the tool name; only --json, --help, --quiet and --timeout are still read.
 */
export function parseCommandLine(argv: string[]): ParsedCommandLine {
  const globals: GlobalOptions = {
    timeout: DEFAULT_TIMEOUT_SECONDS,
    json: false,
    quiet: false,
    verbose: false,
    version: false,
    help: false,
  };
  const rest: string[] = [];
  let command: string | undefined;
  let toolNameSeen = false;

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];

    if (command === "call" && toolNameSeen) {
      // After `call <tool>` the call command parses the rest (including --args).
      if (token === "--json") globals.json = true;
      else if (token === "--help" || token === "-h") globals.help = true;
      else if (token === "--quiet") globals.quiet = true;
      else if (token === "--timeout" || token.startsWith("--timeout=")) {
        const value = token === "--timeout" ? argv[++i] : token.slice("--timeout=".length);
        if (value === undefined) throw usageError("--timeout needs a value.");
        globals.timeout = parseTimeout(value);
      } else rest.push(token);
      continue;
    }

    if (token === "--") {
      // Keep the marker so the command's own parser treats what follows as positionals.
      rest.push("--", ...argv.slice(i + 1));
      break;
    }
    if (token === "-h") {
      globals.help = true;
      continue;
    }
    if (token.startsWith("--")) {
      const eq = token.indexOf("=");
      const name = eq === -1 ? token.slice(2) : token.slice(2, eq);
      const inline = eq === -1 ? undefined : token.slice(eq + 1);
      const valueKey = VALUE_FLAGS[name];
      if (valueKey) {
        let value = inline;
        if (value === undefined) {
          value = argv[i + 1];
          if (value === undefined || value.startsWith("--")) throw usageError(`--${name} needs a value.`);
          i++;
        }
        if (valueKey === "timeout") globals.timeout = parseTimeout(value);
        else (globals as unknown as Record<string, unknown>)[valueKey] = value;
        continue;
      }
      const boolKey = BOOLEAN_FLAGS[name];
      if (boolKey) {
        if (inline !== undefined) throw usageError(`--${name} takes no value.`);
        (globals as unknown as Record<string, unknown>)[boolKey] = true;
        continue;
      }
      rest.push(token);
      continue;
    }
    if (command === undefined && !token.startsWith("-")) {
      command = token;
      continue;
    }
    rest.push(token);
    if (command === "call" && !token.startsWith("-")) toolNameSeen = true;
  }
  return { globals, command, rest };
}

/** util.parseArgs with strict checking, turning its errors into usage errors. */
export function parseCommandArgs<T extends NonNullable<ParseArgsConfig["options"]>>(
  command: string,
  args: string[],
  options: T,
): { values: Record<string, string | boolean | string[] | undefined>; positionals: string[] } {
  try {
    const { values, positionals } = parseArgs({ args, options, allowPositionals: true, strict: true });
    return { values: values as Record<string, string | boolean | string[] | undefined>, positionals };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw usageError(`${message.replace(/\. To specify a positional argument.*$/s, ".")} (see nlgov ${command} --help)`);
  }
}
