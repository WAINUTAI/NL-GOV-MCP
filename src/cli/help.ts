import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { firstSentence, truncate, wrap } from "./output.js";
import { describeParams, exampleCall, type ToolInputSchema } from "./schema-args.js";

export const GLOBAL_HELP = `nlgov - the NL-GOV-MCP tools for Dutch government open data, from the command line

Usage: nlgov [global options] <command> [arguments]

Commands:
  ask <question...>           Ask in plain words; nl_gov_ask picks the source
  tools [filter]              List the tools: name and first sentence
  help [<tool>|<command>]     Parameters of a tool, or help for a command
  call <tool> [--param value] Call any tool with its own parameters
  status                      Target, auth, server version and tool count
  login / logout              Sign in to, or out of, an OAuth profile
  profile list|add|remove     Manage saved remote servers

Target (first match wins; nothing goes remote unless one of the first four says so):
  --url <url>          a remote server; key from --key or NLGOV_MCP_KEY, if set
  --profile <name>     a saved profile (nlgov profile add)
  NLGOV_MCP_URL        a remote server, key from NLGOV_MCP_KEY
  NLGOV_PROFILE        a saved profile
  (none of these)      local: the tools run in this process with your own keys
                       from the environment or ./.env (no server, no port)

Global options:
  --url <url>          Remote NL-GOV-MCP over Streamable HTTP (e.g. https://host/api/mcp)
  --profile <name>     Use a saved profile
  --key <key>          API key for --url (can end up in shell history; prefer NLGOV_MCP_KEY)
  --dotenv <path>      Load this .env file instead of ./.env (./.env never sets NLGOV_*)
  --timeout <seconds>  Per request (default 120)
  --json               Machine-readable output
  --quiet              No "source:" line and no hints on stderr
  --verbose            Server logs at info level (local mode)
  --version            Print the version
  --help, -h           Help (also: nlgov <command> --help, nlgov help <tool>)

Environment:
  NLGOV_MCP_URL, NLGOV_MCP_KEY, NLGOV_PROFILE   target, as above
  NLGOV_CONFIG_DIR     where profiles and sign-ins are kept (default: the per-user config dir)
  DSO_API_KEY, KNMI_API_KEY, ...   source keys for local mode (see the README)

Output: stdout carries only the result, so it can be piped. Commands that talk to
a server print one provenance line on stderr, e.g. "source: local (nl-gov-mcp 0.1.0)".

Exit codes: 0 ok, 1 the tool returned an error, 2 usage error,
3 connection, sign-in or server error.

For AI agents: nlgov tools <word> -> nlgov help <tool> -> nlgov call <tool> --param value.
`;

export const COMMAND_HELP: Record<string, string> = {
  ask: `Usage: nlgov ask <question...> [--top N] [--dry-run] [--format json|csv|markdown_table] [--json]

Ask a question about Dutch government data. Runs nl_gov_ask, which routes the
question to the best source(s) and says which it used.

  --top N        Most records to return (default 10)
  --dry-run      Show the planned requests without calling any source
  --format F     Output format of the records: json, csv or markdown_table
  --json         Print the structured result

Example: nlgov ask inwoners Utrecht --top 5
`,
  tools: `Usage: nlgov tools [filter] [--json]

List the tools, one per line: name and the first sentence of the description.
The filter matches part of a name or description, ignoring case.
--json prints [{ name, description }] with full descriptions.
`,
  help: `Usage: nlgov help [<tool>|<command>]

Without an argument: this CLI's overview. With a command name: that command's help.
With a tool name: its description, parameters (flag, type, required, default, allowed
values) and an example nlgov call line.
`,
  call: `Usage: nlgov [global options] call <tool> [--<param> <value> ...] [--args <json> | --args -] [--json]

Call any tool by name. Flags map to the tool's parameters: the exact name, or
kebab-case for snake_case and camelCase names (--dry-run for dryRun).
  string    --query "huurrecht"
  number    --top 5
  boolean   --dry-run, --dry-run=false, --no-dry-run
  array     repeat the flag, or give a JSON array: --ids '["a","b"]'
  object    JSON: --filters '{"Perioden":"2024JJ00"}'
--args <json> gives the arguments as one JSON object (flags win over it);
--args - reads that JSON from stdin. After the tool name every flag is a tool
parameter (tools have --url and --verbose of their own), except --json, --quiet,
--timeout and --help; put --url, --profile and --key before the tool name.

Windows PowerShell 5.1 drops the inner double quotes of JSON arguments; there,
pipe the JSON in ('{"question":"huurrecht"}' | nlgov call nl_gov_ask --args -)
or escape them as \\".

Example: nlgov call nl_gov_ask --question "inwoners Utrecht" --dry-run
`,
  status: `Usage: nlgov status [--json]

Show the target (local or remote URL), how it was chosen, the auth mode (for OAuth:
whether a sign-in is stored and when the access token expires), the server name
and version, and the tool count. In local mode also the names (never the values)
of the key variables that are set.
`,
  login: `Usage: nlgov login [--profile <name>]

Sign in to an OAuth profile in the browser (PKCE, loopback redirect). The sign-in
URL is printed as well, for when no browser opens. Without --profile: NLGOV_PROFILE,
or the only OAuth profile. Tokens are stored per profile and refreshed automatically.
`,
  logout: `Usage: nlgov logout [--profile <name>]

Delete the stored sign-in (tokens and client registration) of a profile.
`,
  profile: `Usage:
  nlgov profile list [--json]
  nlgov profile add <name> --url <url> [--auth oauth|key|none] [--key-env VAR | --key <key>]
  nlgov profile remove <name>

A profile is a saved remote server. --auth defaults to key when --key-env or --key
is given, else oauth. --key-env names the variable that holds the key (preferred:
the key then never lands in a file); without it, auth key reads NLGOV_MCP_KEY.
A key or sign-in token is only sent over https, or over http to 127.0.0.1,
localhost or [::1].

Example: nlgov profile add team --url https://mcp.example.org/api/mcp --auth oauth
`,
};

/** Help for one tool: name, wrapped description, parameters and an example. */
export function renderToolHelp(tool: Tool, width: number): string {
  const schema = tool.inputSchema as ToolInputSchema;
  const lines: string[] = [tool.name, ""];
  if (tool.description) lines.push(wrap(tool.description, width, "  "), "");
  const params = describeParams(schema);
  if (params.length === 0) {
    lines.push("Parameters: none");
  } else {
    lines.push("Parameters:");
    for (const p of params) {
      const facts: string[] = [p.type, p.required ? "required" : "optional"];
      if (p.default !== undefined) facts.push(`default ${JSON.stringify(p.default)}`);
      if (p.range) facts.push(p.range);
      let head = `  --${p.flag}  (${facts.join(", ")})`;
      if (p.flag !== p.name) head += `  [${p.name}]`;
      lines.push(head);
      if (p.enum && p.enum.length > 0) lines.push(wrap(`one of: ${p.enum.map(String).join(", ")}`, width, "      "));
      if (p.description) lines.push(wrap(p.description, width, "      "));
    }
  }
  lines.push("", "Example:", `  ${exampleCall(tool.name, schema)}`);
  return `${lines.join("\n")}\n`;
}

/** One line per tool: padded name and the first sentence, cut to the width. */
export function renderToolList(tools: Tool[], width: number): string {
  const nameWidth = Math.min(40, Math.max(0, ...tools.map((t) => t.name.length)));
  return tools
    .map((tool) => truncate(`${tool.name.padEnd(nameWidth)}  ${firstSentence(tool.description)}`.trimEnd(), width))
    .join("\n")
    .concat(tools.length > 0 ? "\n" : "");
}
