/** Exit codes of the nlgov CLI; scripts and agents branch on these. */
export const EXIT = {
  ok: 0,
  /** The tool ran and returned isError. */
  toolError: 1,
  /** The command line was wrong (unknown flag, bad value, refused target). */
  usage: 2,
  /** Connecting, signing in or the server itself failed. */
  connection: 3,
} as const;

export type ExitCode = (typeof EXIT)[keyof typeof EXIT];

/** An error whose message is meant for the user as-is, with the exit code to end on. */
export class CliError extends Error {
  constructor(
    readonly exitCode: ExitCode,
    message: string,
  ) {
    super(message);
    this.name = "CliError";
  }
}

export const usageError = (message: string): CliError => new CliError(EXIT.usage, message);
export const connectionError = (message: string): CliError => new CliError(EXIT.connection, message);

/**
 * Replace every secret in a message by a placeholder. Error texts from fetch or a
 * server can echo request details, and keys or tokens must never reach the terminal.
 */
export function redact(message: string, secrets: Iterable<string | undefined>): string {
  let out = message;
  for (const secret of secrets) {
    if (secret && secret.length >= 4) out = out.split(secret).join("[redacted]");
  }
  return out;
}
