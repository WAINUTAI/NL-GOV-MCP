import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import type { FetchLike } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";
import { CALL_RESERVED_FLAGS, GLOBAL_FLAG_NAMES, parseCommandArgs, parseCommandLine, type GlobalOptions } from "./args.js";
import { canAnimate, colorMode, playFrames, welcomeFrames, welcomeScreen } from "./banner.js";
import { connect, describeFailure, guardedFetch, listAllTools, type Connection } from "./connect.js";
import { CliError, EXIT, type ExitCode, redact, usageError } from "./errors.js";
import { COMMAND_HELP, GLOBAL_HELP, renderToolHelp, renderToolList } from "./help.js";
import { login, openBrowser, tokenExpiry } from "./oauth.js";
import { printJson, printToolResult, type Writer } from "./output.js";
import { closestMatches, parseToolArgs, type ToolInputSchema } from "./schema-args.js";
import { configDir, ENV_NAME_RE, Store, stripBom, validateProfileName, type AuthMode, type Profile } from "./store.js";
import { assertSecureTransport, displayUrl, parseServerUrl, provenanceLine, resolveTarget, type Target } from "./target.js";

/** Streams and hooks the CLI uses; tests inject their own so nothing spawns or touches the real config. */
export interface CliIo {
  stdout: Writer & { columns?: number; isTTY?: boolean };
  stderr: Writer;
  stdin?: NodeJS.ReadableStream;
  /** Environment for target resolution and .env loading (default process.env; the local server always reads process.env). */
  env?: NodeJS.ProcessEnv;
  /** Directory whose .env is loaded (default process.cwd()). */
  cwd?: string;
  /** fetch for remote targets (default global fetch). */
  fetch?: FetchLike;
  openBrowser?: (url: string) => void;
  loginTimeoutMs?: number;
}

interface Context {
  io: CliIo;
  env: NodeJS.ProcessEnv;
  globals: GlobalOptions;
  store: Store;
  timeoutMs: number;
  version: string;
}

/** Version from the package.json above this module (src/cli or dist/src/cli). */
export function cliVersion(): string {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 5; i++) {
    const file = path.join(dir, "package.json");
    if (fs.existsSync(file)) {
      try {
        const pkg = JSON.parse(fs.readFileSync(file, "utf8")) as { name?: string; version?: string };
        if (pkg.name === "nl-gov-mcp" && pkg.version) return pkg.version;
      } catch {
        /* keep looking */
      }
    }
    dir = path.dirname(dir);
  }
  return "0.0.0";
}

/**
 * Load ./.env (or --dotenv <path>) into env without overriding what is set.
 * The implicit ./.env only feeds the local server's source keys: its NLGOV_*
 * entries are skipped, because a .env in an untrusted directory (a cloned repo,
 * an agent's workspace) could otherwise pick a remote target or config dir and
 * have the user's keys sent there. An explicit --dotenv file is trusted whole.
 * Returns the NLGOV_* names that were skipped, for a note on stderr.
 */
function loadEnvFile(globals: GlobalOptions, env: NodeJS.ProcessEnv, cwd: string): string[] {
  if (globals.envFile) {
    const file = path.resolve(cwd, globals.envFile);
    if (!fs.existsSync(file)) throw usageError(`--dotenv: ${file} does not exist.`);
    dotenv.config({ path: file, quiet: true, processEnv: env as Record<string, string> });
    return [];
  }
  const file = path.resolve(cwd, ".env");
  if (!fs.existsSync(file)) return [];
  const skipped: string[] = [];
  for (const [name, value] of Object.entries(dotenv.parse(fs.readFileSync(file)))) {
    if (name.toUpperCase().startsWith("NLGOV_")) skipped.push(name);
    else if (!Object.hasOwn(env, name)) env[name] = value;
  }
  return skipped;
}

function hint(ctx: Context, message: string): void {
  if (!ctx.globals.quiet) ctx.io.stderr.write(`${message}\n`);
}

function width(ctx: Context): number {
  const columns = ctx.io.stdout.columns;
  return typeof columns === "number" && columns > 20 ? columns : 100;
}

function secretsOf(ctx: Context, target: Target): Array<string | undefined> {
  if (target.kind !== "remote") return [];
  if (target.auth.mode === "key") return [target.auth.key];
  if (target.auth.mode === "oauth" && target.profile) {
    const tokens = ctx.store.readAuth(target.profile).tokens;
    return [tokens?.access_token, tokens?.refresh_token];
  }
  return [];
}

function targetOf(ctx: Context): Target {
  return resolveTarget({ url: ctx.globals.url, profile: ctx.globals.profile, key: ctx.globals.key }, ctx.env, ctx.store);
}

/** Where commands would run, for the welcome screen; resolved without connecting. */
function describeTargetBriefly(ctx: Context): string {
  try {
    const target = targetOf(ctx);
    if (target.kind === "local") return "local, in this process";
    return target.via === "profile" ? `${displayUrl(target.url)} (profile ${target.profile})` : displayUrl(target.url);
  } catch {
    return "not set up correctly (run nlgov status)";
  }
}

/**
 * Connect, print the provenance line, run `fn`, close. Every failure on the way
 * becomes a CliError with exit 3 (or the CliError `fn` threw).
 */
async function withConnection<T>(ctx: Context, fn: (conn: Connection, target: Target) => Promise<T>, target = targetOf(ctx)): Promise<T> {
  let conn: Connection;
  try {
    conn = await connect(target, {
      timeoutMs: ctx.timeoutMs,
      store: ctx.store,
      clientVersion: ctx.version,
      fetchFn: ctx.io.fetch,
    });
  } catch (error) {
    hint(ctx, provenanceLine(target));
    throw describeFailure(error, target, ctx.timeoutMs, secretsOf(ctx, target));
  }
  hint(ctx, provenanceLine(target, conn.server));
  try {
    return await fn(conn, target);
  } catch (error) {
    throw describeFailure(error, target, ctx.timeoutMs, secretsOf(ctx, target));
  } finally {
    await conn.close();
  }
}

function findTool(tools: Tool[], name: string): Tool {
  const tool = tools.find((t) => t.name === name);
  if (tool) return tool;
  const close = closestMatches(name, tools.map((t) => t.name));
  const suffix = close.length > 0 ? ` Did you mean ${close.join(", ")}?` : "";
  throw usageError(`Unknown tool "${name}".${suffix} (nlgov tools lists them all)`);
}

async function callTool(ctx: Context, conn: Connection, name: string, args: Record<string, unknown>): Promise<CallToolResult> {
  return (await conn.client.callTool({ name, arguments: args }, undefined, { timeout: ctx.timeoutMs })) as CallToolResult;
}

/* ------------------------------------------------------------------ */
/*  Commands                                                           */
/* ------------------------------------------------------------------ */

const ASK_FORMATS = ["json", "csv", "markdown_table"];

async function cmdAsk(ctx: Context, rest: string[]): Promise<ExitCode> {
  const { values, positionals } = parseCommandArgs("ask", rest, {
    top: { type: "string" },
    "dry-run": { type: "boolean" },
    format: { type: "string" },
  });
  const question = positionals.join(" ").trim();
  if (!question) throw usageError('Ask a question, e.g. nlgov ask "inwoners Utrecht".');
  const args: Record<string, unknown> = { question };
  if (values.top !== undefined) {
    const top = String(values.top);
    if (!/^\d+$/.test(top) || Number(top) < 1) throw usageError(`--top takes a positive whole number, not "${top}".`);
    args.top = Number(top);
  }
  if (values["dry-run"]) args.dryRun = true;
  if (values.format !== undefined) {
    const format = String(values.format);
    if (!ASK_FORMATS.includes(format)) throw usageError(`--format must be one of: ${ASK_FORMATS.join(", ")}.`);
    args.outputFormat = format;
  }
  return withConnection(ctx, async (conn) => {
    const result = await callTool(ctx, conn, "nl_gov_ask", args);
    return printToolResult(result, ctx.globals.json, ctx.io.stdout, ctx.io.stderr);
  });
}

async function cmdTools(ctx: Context, rest: string[]): Promise<ExitCode> {
  const { positionals } = parseCommandArgs("tools", rest, {});
  if (positionals.length > 1) throw usageError("nlgov tools takes one filter word at most (quote a phrase).");
  const filter = positionals[0]?.toLowerCase();
  return withConnection(ctx, async (conn) => {
    let tools = await listAllTools(conn.client, ctx.timeoutMs);
    if (filter) {
      tools = tools.filter((t) => t.name.toLowerCase().includes(filter) || (t.description ?? "").toLowerCase().includes(filter));
    }
    if (ctx.globals.json) printJson(ctx.io.stdout, tools.map((t) => ({ name: t.name, description: t.description ?? "" })));
    else ctx.io.stdout.write(renderToolList(tools, width(ctx)));
    return EXIT.ok;
  });
}

async function toolHelp(ctx: Context, name: string): Promise<ExitCode> {
  return withConnection(ctx, async (conn) => {
    const tool = findTool(await listAllTools(conn.client, ctx.timeoutMs), name);
    if (ctx.globals.json) printJson(ctx.io.stdout, { name: tool.name, description: tool.description ?? "", inputSchema: tool.inputSchema });
    else ctx.io.stdout.write(renderToolHelp(tool, width(ctx)));
    return EXIT.ok;
  });
}

async function cmdHelp(ctx: Context, rest: string[]): Promise<ExitCode> {
  const { positionals } = parseCommandArgs("help", rest, {});
  const topic = positionals[0];
  if (!topic) {
    ctx.io.stdout.write(GLOBAL_HELP);
    return EXIT.ok;
  }
  if (Object.hasOwn(COMMAND_HELP, topic)) {
    ctx.io.stdout.write(COMMAND_HELP[topic]);
    return EXIT.ok;
  }
  return toolHelp(ctx, topic);
}

async function readStdin(stream: NodeJS.ReadableStream): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : (chunk as Buffer));
  return Buffer.concat(chunks).toString("utf8");
}

async function parseArgsJson(ctx: Context, raw: string): Promise<Record<string, unknown>> {
  // Windows PowerShell puts a UTF-8 BOM in front of piped text.
  const text = stripBom(raw === "-" ? await readStdin(ctx.io.stdin ?? process.stdin) : raw);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw usageError(`--args${raw === "-" ? " (stdin)" : ""} is not valid JSON.`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw usageError("--args takes a JSON object.");
  return parsed as Record<string, unknown>;
}

async function cmdCall(ctx: Context, rest: string[]): Promise<ExitCode> {
  const [toolName, ...tokens] = rest;
  if (!toolName || toolName.startsWith("-")) {
    if (ctx.globals.help) {
      ctx.io.stdout.write(COMMAND_HELP.call);
      return EXIT.ok;
    }
    throw usageError("Name the tool first: nlgov call <tool> [--param value ...] (nlgov tools lists them).");
  }
  if (ctx.globals.help) return toolHelp(ctx, toolName);

  // Pull out --args; everything else is a tool parameter.
  const toolTokens: string[] = [];
  let argsRaw: string | undefined;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === "--args" || token.startsWith("--args=")) {
      if (argsRaw !== undefined) throw usageError("--args is given more than once.");
      argsRaw = token === "--args" ? tokens[++i] : token.slice("--args=".length);
      if (argsRaw === undefined) throw usageError("--args needs a JSON object or - for stdin.");
      continue;
    }
    toolTokens.push(token);
  }
  const base = argsRaw === undefined ? undefined : await parseArgsJson(ctx, argsRaw);

  return withConnection(ctx, async (conn) => {
    const tool = findTool(await listAllTools(conn.client, ctx.timeoutMs), toolName);
    const schema = tool.inputSchema as ToolInputSchema;
    for (const reserved of CALL_RESERVED_FLAGS) {
      // The CLI keeps these names; a tool that used one could still get it through --args.
      if (schema.properties && Object.hasOwn(schema.properties, reserved)) {
        hint(ctx, `note: --${reserved} is read by nlgov; pass the tool's ${reserved} parameter with --args.`);
      }
    }
    const args = parseToolArgs(toolTokens, schema, { toolName: tool.name, base });
    const result = await callTool(ctx, conn, tool.name, args);
    return printToolResult(result, ctx.globals.json, ctx.io.stdout, ctx.io.stderr);
  });
}

const KEY_NAME_RE = /(_API_KEY|_KEY|_USERNAME|_PASSWORD)$/;

async function cmdStatus(ctx: Context, rest: string[]): Promise<ExitCode> {
  parseCommandArgs("status", rest, {});
  const target = targetOf(ctx);
  const info: Record<string, unknown> = { target: target.kind === "local" ? "local" : displayUrl(target.url) };
  if (target.kind === "remote") {
    info.via = target.via === "profile" ? `profile ${target.profile}` : target.via === "env-url" ? "NLGOV_MCP_URL" : "--url";
    if (target.auth.mode === "key") info.auth = { mode: "key", from: target.auth.source };
    else if (target.auth.mode === "oauth") {
      const state = ctx.store.readAuth(target.profile as string);
      const ownState = state.serverUrl === target.url.href ? state : {};
      const expiry = tokenExpiry(ownState);
      info.auth = {
        mode: "oauth",
        signed_in: Boolean(ownState.tokens),
        access_token_expires: expiry?.toISOString(),
        access_token_expired: expiry ? expiry.getTime() <= Date.now() : undefined,
        refresh_token_stored: Boolean(ownState.tokens?.refresh_token),
      };
    } else info.auth = { mode: "none" };
  } else {
    info.keys_set = Object.keys(ctx.env)
      .filter((name) => KEY_NAME_RE.test(name) && !name.startsWith("NLGOV_") && ctx.env[name])
      .sort();
  }
  info.config_dir = ctx.store.dir;

  let failure: CliError | undefined;
  try {
    await withConnection(
      ctx,
      async (conn) => {
        info.server = conn.server;
        info.tools = (await listAllTools(conn.client, ctx.timeoutMs)).length;
      },
      target,
    );
  } catch (error) {
    failure = error instanceof CliError ? error : describeFailure(error, target, ctx.timeoutMs, secretsOf(ctx, target));
    info.error = failure.message;
  }

  if (ctx.globals.json) {
    printJson(ctx.io.stdout, info);
  } else {
    const lines = [`target:  ${String(info.target)}${info.via ? ` (${String(info.via)})` : ""}`];
    const a = info.auth as Record<string, unknown> | undefined;
    if (a?.mode === "key") lines.push(`auth:    key from ${String(a.from)}`);
    else if (a?.mode === "oauth") {
      const parts = [a.signed_in ? "signed in" : "not signed in"];
      if (a.access_token_expires) parts.push(`access token ${a.access_token_expired ? "expired" : "expires"} ${String(a.access_token_expires)}`);
      if (a.refresh_token_stored) parts.push("refresh token stored");
      lines.push(`auth:    oauth (${parts.join(", ")})`);
    } else if (a?.mode === "none") lines.push("auth:    none");
    if (info.server) {
      const s = info.server as { name: string; version: string };
      lines.push(`server:  ${s.name} ${s.version}`, `tools:   ${String(info.tools)}`);
    }
    if (Array.isArray(info.keys_set)) {
      lines.push(`keys:    ${info.keys_set.length > 0 ? info.keys_set.join(", ") : "none set (tools that need a key say so)"}`);
    }
    lines.push(`config:  ${ctx.store.dir}`);
    ctx.io.stdout.write(`${lines.join("\n")}\n`);
  }
  if (failure) {
    ctx.io.stderr.write(`nlgov: ${failure.message}\n`);
    return failure.exitCode;
  }
  return EXIT.ok;
}

/** Profile for login/logout: --profile, else NLGOV_PROFILE, else the only OAuth profile. */
function loginProfile(ctx: Context, command: string): string {
  if (ctx.globals.url) throw usageError(`nlgov ${command} works with a profile: nlgov profile add <name> --url <url> --auth oauth`);
  const named = ctx.globals.profile || ctx.env.NLGOV_PROFILE;
  if (named) return validateProfileName(named);
  const oauthProfiles = Object.entries(ctx.store.readConfig().profiles).filter(([, p]) => p.auth === "oauth");
  if (oauthProfiles.length === 1) return oauthProfiles[0][0];
  throw usageError(
    oauthProfiles.length === 0
      ? "No OAuth profile yet: nlgov profile add <name> --url <url> --auth oauth"
      : `Name the profile: nlgov ${command} --profile <name> (${oauthProfiles.map(([n]) => n).join(", ")})`,
  );
}

async function cmdLogin(ctx: Context, rest: string[]): Promise<ExitCode> {
  parseCommandArgs("login", rest, {});
  const name = loginProfile(ctx, "login");
  const profile = ctx.store.getProfile(name);
  if (!profile) throw usageError(`No profile named ${name}. Add it with: nlgov profile add ${name} --url <url> --auth oauth`);
  if (profile.auth !== "oauth") throw usageError(`Profile ${name} uses auth ${profile.auth}; login is for OAuth profiles.`);
  const url = parseServerUrl(profile.url);
  assertSecureTransport(url, true);
  const target: Target = { kind: "remote", url, auth: { mode: "oauth" }, via: "profile", profile: name };

  const base = ctx.io.fetch ?? fetch;
  // The SDK sets no timeout on the OAuth requests; bound each one by --timeout.
  const timed: FetchLike = (input, init) => base(input, { ...init, signal: init?.signal ?? AbortSignal.timeout(ctx.timeoutMs) });
  try {
    await login({
      store: ctx.store,
      profile: name,
      serverUrl: url.href,
      fetchFn: guardedFetch(timed, true),
      timeoutMs: ctx.io.loginTimeoutMs,
      onAuthorizationUrl: (authUrl) => {
        // Always print it: the browser may not open (no desktop, remote shell).
        ctx.io.stderr.write(`Sign in to ${url.host} in your browser. If it does not open, visit:\n  ${authUrl.href}\n`);
        (ctx.io.openBrowser ?? openBrowser)(authUrl.href);
      },
    });
  } catch (error) {
    throw describeFailure(error, target, ctx.timeoutMs, secretsOf(ctx, target));
  }
  return withConnection(
    ctx,
    async (conn) => {
      const count = (await listAllTools(conn.client, ctx.timeoutMs)).length;
      if (ctx.globals.json) printJson(ctx.io.stdout, { profile: name, signed_in: true, tools: count });
      else ctx.io.stdout.write(`Signed in (profile ${name}); ${count} tools available.\n`);
      return EXIT.ok;
    },
    target,
  );
}

async function cmdLogout(ctx: Context, rest: string[]): Promise<ExitCode> {
  parseCommandArgs("logout", rest, {});
  const name = loginProfile(ctx, "logout");
  const removed = ctx.store.deleteAuth(name);
  if (ctx.globals.json) printJson(ctx.io.stdout, { profile: name, signed_out: removed });
  else ctx.io.stdout.write(removed ? `Signed out of profile ${name}.\n` : `Profile ${name} had no stored sign-in.\n`);
  return EXIT.ok;
}

/** A stored profile URL as shown: without query or fragment, like the provenance line. */
function shownUrl(value: string): string {
  try {
    return displayUrl(new URL(value));
  } catch {
    return "(invalid URL)";
  }
}

async function cmdProfile(ctx: Context, rest: string[]): Promise<ExitCode> {
  const [sub, ...args] = rest;
  if (sub === "list") {
    parseCommandArgs("profile", args, {});
    const { profiles } = ctx.store.readConfig();
    const rows = Object.entries(profiles).map(([name, p]) => ({
      name,
      url: shownUrl(p.url),
      auth: p.auth,
      key_env: p.keyEnv,
      key_stored: p.key ? true : undefined,
      signed_in: p.auth === "oauth" ? Boolean(ctx.store.readAuth(name).tokens) : undefined,
      default: ctx.env.NLGOV_PROFILE?.toLowerCase() === name || undefined,
    }));
    if (ctx.globals.json) {
      printJson(ctx.io.stdout, rows);
    } else if (rows.length === 0) {
      ctx.io.stdout.write("No profiles. Add one with: nlgov profile add <name> --url <url>\n");
    } else {
      for (const r of rows) {
        const extra =
          r.auth === "key" ? (r.key_env ? `key from ${r.key_env}` : r.key_stored ? "key stored" : "key from NLGOV_MCP_KEY")
          : r.auth === "oauth" ? (r.signed_in ? "signed in" : "not signed in")
          : "";
        ctx.io.stdout.write(`${r.default ? "*" : " "} ${r.name}  ${r.url}  ${r.auth}${extra ? ` (${extra})` : ""}\n`);
      }
    }
    return EXIT.ok;
  }

  if (sub === "add") {
    const { values, positionals } = parseCommandArgs("profile", args, {
      auth: { type: "string" },
      "key-env": { type: "string" },
    });
    if (positionals.length !== 1) throw usageError("Usage: nlgov profile add <name> --url <url> [--auth oauth|key|none] [--key-env VAR | --key <key>]");
    const name = validateProfileName(positionals[0]);
    if (!ctx.globals.url) throw usageError("nlgov profile add needs --url <url>.");
    const url = parseServerUrl(ctx.globals.url);
    const keyEnv = values["key-env"] as string | undefined;
    const key = ctx.globals.key;
    if (keyEnv && key) throw usageError("Use --key-env or --key, not both.");
    if (keyEnv && !ENV_NAME_RE.test(keyEnv)) throw usageError(`--key-env takes a variable name, not "${keyEnv}".`);
    const authRaw = (values.auth as string | undefined) ?? (keyEnv || key ? "key" : "oauth");
    if (!["oauth", "key", "none"].includes(authRaw)) throw usageError("--auth must be oauth, key or none.");
    const auth = authRaw as AuthMode;
    if (auth !== "key" && (keyEnv || key)) throw usageError(`--key-env and --key only apply to --auth key.`);
    assertSecureTransport(url, auth !== "none");

    const previous = ctx.store.getProfile(name);
    const profile: Profile = { url: url.href, auth };
    if (keyEnv) profile.keyEnv = keyEnv;
    if (key) profile.key = key;
    ctx.store.setProfile(name, profile);
    // A sign-in belongs to one server: drop it when the URL or auth mode changes.
    if (previous && (previous.url !== profile.url || previous.auth !== profile.auth)) ctx.store.deleteAuth(name);

    if (key) hint(ctx, `hint: the key is stored in ${ctx.store.configFile}; --key-env <VAR> keeps it out of files.`);
    if (ctx.globals.json) printJson(ctx.io.stdout, { name, url: displayUrl(url), auth, key_env: keyEnv, updated: Boolean(previous) });
    else {
      ctx.io.stdout.write(`${previous ? "Updated" : "Saved"} profile ${name}: ${displayUrl(url)} (${auth}).\n`);
      if (auth === "oauth") hint(ctx, `Next: nlgov login --profile ${name}`);
    }
    return EXIT.ok;
  }

  if (sub === "remove") {
    const { positionals } = parseCommandArgs("profile", args, {});
    if (positionals.length !== 1) throw usageError("Usage: nlgov profile remove <name>");
    const name = validateProfileName(positionals[0]);
    if (!ctx.store.removeProfile(name)) throw usageError(`No profile named ${name}.`);
    if (ctx.globals.json) printJson(ctx.io.stdout, { name, removed: true });
    else ctx.io.stdout.write(`Removed profile ${name} and its sign-in.\n`);
    return EXIT.ok;
  }

  throw usageError(sub ? `Unknown profile command "${sub}": use list, add or remove.` : "Usage: nlgov profile list | add | remove");
}

const COMMANDS: Record<string, (ctx: Context, rest: string[]) => Promise<ExitCode>> = {
  ask: cmdAsk,
  tools: cmdTools,
  help: cmdHelp,
  call: cmdCall,
  status: cmdStatus,
  login: cmdLogin,
  logout: cmdLogout,
  profile: cmdProfile,
};

function defaultIo(): CliIo {
  return { stdout: process.stdout, stderr: process.stderr, stdin: process.stdin };
}

/**
 * Run the CLI with argv (without node and script) and return the exit code.
 * Writes only to the given streams; the caller exits the process.
 */
export async function run(argv: string[], io: CliIo = defaultIo()): Promise<ExitCode> {
  const env = io.env ?? process.env;
  let flagKey: string | undefined;
  try {
    const { globals, command, rest } = parseCommandLine(argv);
    flagKey = globals.key;
    const skippedEnv = loadEnvFile(globals, env, io.cwd ?? process.cwd());
    if (skippedEnv.length > 0 && !globals.quiet) {
      io.stderr.write(`note: ignored ${skippedEnv.join(", ")} from ./.env (NLGOV_* only count from the environment or --dotenv <file>).\n`);
    }
    // pino (stderr) reads LOG_LEVEL when the server loads; keep its info lines out of the way.
    if (globals.verbose) process.env.LOG_LEVEL = "info";
    else process.env.LOG_LEVEL ??= "warn";

    const ctx: Context = {
      io,
      env,
      globals,
      store: new Store(configDir(env)),
      timeoutMs: Math.round(globals.timeout * 1000),
      version: cliVersion(),
    };

    if (globals.version) {
      io.stdout.write(`nlgov ${ctx.version}\n`);
      return EXIT.ok;
    }
    if (!command) {
      // A mistyped global flag must not read as success to a script.
      const unknown = rest.find((token) => token !== "--");
      if (unknown !== undefined) {
        const name = unknown.replace(/^-+/, "").split("=")[0];
        const close = closestMatches(name, [...GLOBAL_FLAG_NAMES]).map((n) => `--${n}`);
        throw usageError(`Unknown option "${unknown}".${close.length > 0 ? ` Did you mean ${close.join(", ")}?` : ""} (nlgov --help)`);
      }
      // People at a terminal get the welcome screen; scripts, pipes and --help the plain help.
      if (io.stdout.isTTY && !globals.help && !globals.json) {
        const options = {
          version: ctx.version,
          target: describeTargetBriefly(ctx),
          mode: colorMode(env, true),
          columns: io.stdout.columns,
        };
        const stdinIsTTY = (io.stdin as { isTTY?: boolean } | undefined)?.isTTY === true;
        const frames = canAnimate(env, options.mode, stdinIsTTY) ? welcomeFrames(options) : null;
        if (frames) await playFrames(frames, io.stdout);
        else io.stdout.write(welcomeScreen(options));
        return EXIT.ok;
      }
      io.stdout.write(GLOBAL_HELP);
      return EXIT.ok;
    }
    const handler = COMMANDS[command];
    if (!handler) {
      const close = closestMatches(command, Object.keys(COMMANDS));
      throw usageError(`Unknown command "${command}".${close.length > 0 ? ` Did you mean ${close.join(", ")}?` : ""} (nlgov --help)`);
    }
    // `call <tool> --help` shows the tool's help; other commands show their own.
    if (globals.help && command !== "call") {
      io.stdout.write(command === "help" ? GLOBAL_HELP : COMMAND_HELP[command]);
      return EXIT.ok;
    }
    if (globals.key && !globals.quiet && command !== "profile") {
      io.stderr.write("warning: --key can end up in your shell history; prefer NLGOV_MCP_KEY or a profile with --key-env.\n");
    }
    return await handler(ctx, rest);
  } catch (error) {
    const cliError = error instanceof CliError ? error : new CliError(EXIT.connection, error instanceof Error ? error.message : String(error));
    io.stderr.write(`nlgov: ${redact(cliError.message, [flagKey, env.NLGOV_MCP_KEY])}\n`);
    return cliError.exitCode;
  }
}
