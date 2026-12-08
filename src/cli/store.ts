import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import type { OAuthClientInformationMixed, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";
import { usageError } from "./errors.js";

/**
 * Profile names double as file names, so they stay short and filesystem-safe.
 * Any case is accepted, but names are kept in lower case: on Windows and macOS
 * "team" and "Team" would share one auth file.
 */
export const PROFILE_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/i;

/** An environment variable name, as a profile's keyEnv. */
export const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

export type AuthMode = "oauth" | "key" | "none";

export interface Profile {
  url: string;
  auth: AuthMode;
  /** Name of the env var that holds the key (preferred over a stored key). */
  keyEnv?: string;
  /** A raw key stored in config.json (allowed, but keyEnv is preferred). */
  key?: string;
}

export interface CliConfig {
  profiles: Record<string, Profile>;
}

/** OAuth state of one profile, kept apart from config.json so logout can delete it whole. */
export interface AuthState {
  /** The MCP URL the state belongs to; state for another URL is ignored, so tokens never go to a different server. */
  serverUrl?: string;
  tokens?: OAuthTokens;
  /** When the tokens were saved (ms since epoch), to tell when the access token expires. */
  tokensSavedAt?: number;
  clientInformation?: OAuthClientInformationMixed;
  codeVerifier?: string;
}

const profileSchema = z.object({
  url: z.string(),
  auth: z.enum(["oauth", "key", "none"]),
  keyEnv: z.string().regex(ENV_NAME_RE).optional(),
  key: z.string().optional(),
});

const configSchema = z.object({ profiles: z.record(z.string(), profileSchema).default({}) });

/**
 * Directory for config.json and auth/: NLGOV_CONFIG_DIR, else the platform's
 * per-user config location.
 */
export function configDir(env: NodeJS.ProcessEnv = process.env): string {
  if (env.NLGOV_CONFIG_DIR) return path.resolve(env.NLGOV_CONFIG_DIR);
  if (process.platform === "win32") {
    const appData = env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
    return path.join(appData, "nl-gov-mcp");
  }
  const base = env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
  return path.join(base, "nl-gov-mcp");
}

/** Check a profile name and return it in lower case, the form used as key and file name. */
export function validateProfileName(name: string): string {
  if (!PROFILE_NAME_RE.test(name)) {
    throw usageError(
      `Invalid profile name "${name}": use 1-40 letters, digits, '-' or '_', starting with a letter or digit.`,
    );
  }
  return name.toLowerCase();
}

function ensureDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  // mkdir's mode is masked by the umask and ignored on Windows; chmod is best-effort.
  try {
    fs.chmodSync(dir, 0o700);
  } catch {
    /* best-effort */
  }
}

/**
 * Write JSON via a temp file in the same directory and a rename, so a crash or a
 * second process never sees half a file. Rotated refresh tokens depend on this:
 * losing one means signing in again.
 */
export function atomicWriteJson(file: string, data: unknown): void {
  const dir = path.dirname(file);
  ensureDir(dir);
  const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", { mode: 0o600 });
  try {
    fs.chmodSync(tmp, 0o600);
  } catch {
    /* best-effort on Windows */
  }
  let lastError: unknown;
  // Windows can refuse a rename while another process briefly holds the target open.
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      fs.renameSync(tmp, file);
      return;
    } catch (error) {
      lastError = error;
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "EPERM" && code !== "EBUSY" && code !== "EACCES") break;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20 * (attempt + 1));
    }
  }
  try {
    fs.rmSync(tmp, { force: true });
  } catch {
    /* ignore */
  }
  throw lastError;
}

/** Drop a leading UTF-8 BOM: Windows PowerShell 5.1 and some editors write one. */
export function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function readJson(file: string): unknown {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  try {
    return JSON.parse(stripBom(text));
  } catch {
    throw usageError(`${file} is not valid JSON; fix or delete it.`);
  }
}

/** Profiles and per-profile OAuth state on disk. */
export class Store {
  constructor(readonly dir: string) {}

  get configFile(): string {
    return path.join(this.dir, "config.json");
  }

  authFile(name: string): string {
    return path.join(this.dir, "auth", `${validateProfileName(name)}.json`);
  }

  readConfig(): CliConfig {
    const raw = readJson(this.configFile);
    if (raw === undefined) return { profiles: {} };
    const parsed = configSchema.safeParse(raw);
    if (!parsed.success) throw usageError(`${this.configFile} has an unexpected shape; fix or delete it.`);
    // Hand-edited names may carry capitals; keys are lower case like the auth files.
    const profiles: Record<string, Profile> = {};
    for (const [name, profile] of Object.entries(parsed.data.profiles)) {
      const key = name.toLowerCase();
      if (Object.hasOwn(profiles, key)) {
        throw usageError(`${this.configFile} has two profiles named ${key} (names ignore case); remove one.`);
      }
      profiles[key] = profile;
    }
    return { profiles };
  }

  writeConfig(config: CliConfig): void {
    atomicWriteJson(this.configFile, config);
  }

  getProfile(name: string): Profile | undefined {
    const key = validateProfileName(name);
    const { profiles } = this.readConfig();
    return Object.hasOwn(profiles, key) ? profiles[key] : undefined;
  }

  setProfile(name: string, profile: Profile): void {
    const key = validateProfileName(name);
    const config = this.readConfig();
    config.profiles[key] = profile;
    this.writeConfig(config);
  }

  /** Remove a profile and its OAuth state; returns whether the profile existed. */
  removeProfile(name: string): boolean {
    const key = validateProfileName(name);
    const config = this.readConfig();
    const existed = Object.hasOwn(config.profiles, key);
    if (existed) {
      delete config.profiles[key];
      this.writeConfig(config);
    }
    this.deleteAuth(key);
    return existed;
  }

  readAuth(name: string): AuthState {
    const raw = readJson(this.authFile(name));
    return raw && typeof raw === "object" ? (raw as AuthState) : {};
  }

  writeAuth(name: string, state: AuthState): void {
    atomicWriteJson(this.authFile(name), state);
  }

  /** Apply a change to the stored auth state, re-reading first so a parallel process's rotation is not lost. */
  updateAuth(name: string, change: (state: AuthState) => AuthState): AuthState {
    const next = change(this.readAuth(name));
    this.writeAuth(name, next);
    return next;
  }

  /** Delete the profile's tokens, client registration and verifier; returns whether there was any. */
  deleteAuth(name: string): boolean {
    const file = this.authFile(name);
    const existed = fs.existsSync(file);
    fs.rmSync(file, { force: true });
    return existed;
  }
}
