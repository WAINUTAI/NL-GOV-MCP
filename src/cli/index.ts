#!/usr/bin/env node
import { run } from "./run.js";

/** Resolve once everything written so far has been handed to the OS (Windows pipes are async). */
function flush(stream: NodeJS.WriteStream): Promise<void> {
  return new Promise((resolve) => {
    if (stream.destroyed || !stream.writable) resolve();
    else stream.write("", () => resolve());
  });
}

// A closed pipe (nlgov tools | head) is not an error worth a stack trace.
for (const stream of [process.stdout, process.stderr]) {
  stream.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code === "EPIPE") process.exit(0);
  });
}

const code = await run(process.argv.slice(2));
await flush(process.stdout);
await flush(process.stderr);
// Some tools leave timers (caches, circuit breakers) running; exit explicitly once output is out.
process.exit(code);
