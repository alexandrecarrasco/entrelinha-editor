import { HttpError } from "./http.js";
import type { User } from "./auth.js";

/*
 * A Model Context Protocol server, so an AI assistant (Claude, or any other MCP client) can
 * work on documents as an agent: read them, propose changes as suggestions, and comment.
 *
 * Transport: Streamable HTTP without sessions or streams. The client POSTs JSON-RPC messages
 * and gets the answer as JSON in the response. Who is calling is the agent whose token came
 * as a Bearer header, so everything here is bound by what agents may do.
 */

export interface McpTool {
  name: string;
  title: string;
  description: string;
  /** JSON Schema of the arguments. */
  inputSchema: Record<string, unknown>;
  /** True when the tool changes nothing. */
  readOnly: boolean;
  /** Returns what to tell the assistant: text, or a value sent as JSON. */
  run(me: User, args: Record<string, unknown>): Promise<unknown>;
}

const PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];

const INSTRUCTIONS = [
  "entrelinha is a collaborative document editor. You act in it as an AI agent, under your own name.",
  "You cannot change a document's text directly: suggest_content writes new content and suggest_edits changes existing text, both as suggestions that people accept or reject; add_comment and reply_to_comment leave notes in the margin.",
  "Read a document before proposing edits to it, and quote its text exactly.",
].join(" ");

interface RpcRequest {
  jsonrpc?: unknown;
  id?: unknown;
  method?: unknown;
  params?: unknown;
}

const rpcError = (id: unknown, code: number, message: string) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

export function createMcp(tools: McpTool[], info: { name: string; version: string }) {
  const byName = new Map(tools.map((t) => [t.name, t]));

  /** Handles one JSON-RPC message; null when it needs no answer (a notification). */
  async function handleOne(me: User, message: unknown): Promise<object | null> {
    if (typeof message !== "object" || message === null || Array.isArray(message)) return rpcError(null, -32600, "not a JSON-RPC message");
    const { id, method, params } = message as RpcRequest;
    if (typeof method !== "string") return id === undefined ? null : rpcError(id, -32600, "not a JSON-RPC request");
    if (id === undefined) return null; // notifications (such as notifications/initialized)
    const result = (value: unknown) => ({ jsonrpc: "2.0", id, result: value });
    const args = (typeof params === "object" && params !== null ? params : {}) as Record<string, unknown>;

    switch (method) {
      case "initialize": {
        const asked = args.protocolVersion;
        return result({
          protocolVersion: typeof asked === "string" && PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
          capabilities: { tools: {} },
          serverInfo: info,
          instructions: `${INSTRUCTIONS} Here you are "${me.displayName}".`,
        });
      }
      case "ping":
        return result({});
      case "tools/list":
        return result({
          tools: tools.map((t) => ({
            name: t.name,
            title: t.title,
            description: t.description,
            inputSchema: t.inputSchema,
            annotations: { title: t.title, readOnlyHint: t.readOnly, destructiveHint: false, openWorldHint: false },
          })),
        });
      case "tools/call": {
        const tool = typeof args.name === "string" ? byName.get(args.name) : undefined;
        if (!tool) return rpcError(id, -32602, `unknown tool: ${String(args.name)}`);
        const input = (typeof args.arguments === "object" && args.arguments !== null ? args.arguments : {}) as Record<string, unknown>;
        try {
          const value = await tool.run(me, input);
          return result({ content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }] });
        } catch (error) {
          // The assistant should read why a tool refused (no access, text not found) and adapt.
          if (!(error instanceof HttpError)) console.error(`tool ${tool.name} failed:`, error);
          const text = error instanceof HttpError ? error.message : "something went wrong on the server";
          return result({ content: [{ type: "text", text }], isError: true });
        }
      }
      default:
        return rpcError(id, -32601, `unknown method: ${method}`);
    }
  }

  /** Handles a POST body: one message, or a batch. Returns null when nothing needs an answer. */
  return async function handle(me: User, body: unknown): Promise<object | object[] | null> {
    if (Array.isArray(body)) {
      const answers = (await Promise.all(body.map((message) => handleOne(me, message)))).filter((a) => a !== null);
      return answers.length > 0 ? answers : null;
    }
    return handleOne(me, body);
  };
}

/** Argument readers for tools; each throws a 400 naming the argument. */
export function stringArg(args: Record<string, unknown>, name: string, max = 10_000): string {
  const value = args[name];
  if (typeof value !== "string" || value.length === 0 || value.length > max) {
    throw new HttpError(400, "bad_request", `${name} must be text of 1-${max} characters`);
  }
  return value;
}
