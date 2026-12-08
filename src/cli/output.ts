import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { EXIT, type ExitCode } from "./errors.js";

export interface Writer {
  write(chunk: string): unknown;
}

/** Text of a result's content blocks; non-text blocks become a one-line note. */
export function resultText(result: CallToolResult): string {
  const parts: string[] = [];
  for (const block of result.content ?? []) {
    if (block.type === "text") parts.push(block.text);
    else if (block.type === "resource_link") parts.push(`[resource] ${block.uri}`);
    else if (block.type === "resource") parts.push(`[resource] ${block.resource.uri}`);
    else parts.push(`[${block.type}${"mimeType" in block && block.mimeType ? ` ${block.mimeType}` : ""}]`);
  }
  return parts.join("\n");
}

const withNewline = (text: string): string => (text.endsWith("\n") ? text : `${text}\n`);

/**
 * Print a tool result and return the exit code. Human mode prints the text as the
 * tool wrote it; --json prints structuredContent, else the text parsed as JSON,
 * else the raw text. A result with isError goes to stderr with exit 1.
 */
export function printToolResult(result: CallToolResult, json: boolean, stdout: Writer, stderr: Writer): ExitCode {
  const text = resultText(result);
  if (result.isError) {
    stderr.write(withNewline(text || "The tool reported an error without a message."));
    return EXIT.toolError;
  }
  if (!json) {
    if (text) stdout.write(withNewline(text));
    return EXIT.ok;
  }
  if (result.structuredContent !== undefined) {
    stdout.write(`${JSON.stringify(result.structuredContent, null, 2)}\n`);
    return EXIT.ok;
  }
  try {
    stdout.write(`${JSON.stringify(JSON.parse(text), null, 2)}\n`);
  } catch {
    stdout.write(withNewline(text));
  }
  return EXIT.ok;
}

export function printJson(stdout: Writer, value: unknown): void {
  stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

const ABBREVIATIONS = /(?:\b(?:e\.g|i\.e|bijv|o\.a|vs|etc|incl|excl|ca|nr|art)\.)$/i;

/** First sentence of a description (stops at . ! ? followed by a space, skipping common abbreviations). */
export function firstSentence(text: string | undefined): string {
  const flat = (text ?? "").replace(/\s+/g, " ").trim();
  const re = /[.!?](?=\s|$)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(flat))) {
    const upto = flat.slice(0, match.index + 1);
    if (!ABBREVIATIONS.test(upto)) return upto;
  }
  return flat;
}

export function truncate(text: string, width: number): string {
  if (width <= 3 || text.length <= width) return text;
  return `${text.slice(0, width - 3).trimEnd()}...`;
}

/** Word-wrap text to `width` columns with every line indented. */
export function wrap(text: string, width: number, indent = ""): string {
  const words = text.replace(/\s+/g, " ").trim().split(" ");
  const lines: string[] = [];
  let line = "";
  const max = Math.max(20, width - indent.length);
  for (const word of words) {
    if (!word) continue;
    if (line && line.length + 1 + word.length > max) {
      lines.push(indent + line);
      line = word;
    } else {
      line = line ? `${line} ${word}` : word;
    }
  }
  if (line) lines.push(indent + line);
  return lines.join("\n");
}
