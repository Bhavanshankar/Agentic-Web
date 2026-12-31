// Minimal MCP client over Streamable HTTP (JSON-RPC 2.0), for MCP descriptors in
// a network (`{"url": "...", "tools": [...]}`), FR-MCP-001/002.
// - No credentials are attached; MCP auth is separate from the LLM key (spec §5).
// - Called only after the peer-policy and consent guards approve the origin.
import { AgenticError, ErrorCode } from "../core/errors.js";

const PROTOCOL_VERSION = "2025-06-18";

export class McpClient {
  constructor(url, { fetchFn = globalThis.fetch?.bind(globalThis), timeoutMs = 15_000 } = {}) {
    this.url = url;
    this.fetchFn = fetchFn;
    this.timeoutMs = timeoutMs;
    this.sessionId = null;
    this.initialized = false;
    this.seq = 0;
  }

  async #rpc(method, params, { notify = false } = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    const body = { jsonrpc: "2.0", method, ...(params ? { params } : {}), ...(notify ? {} : { id: ++this.seq }) };
    let res;
    try {
      res = await this.fetchFn(this.url, {
        method: "POST",
        credentials: "omit",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          "MCP-Protocol-Version": PROTOCOL_VERSION,
          ...(this.sessionId ? { "Mcp-Session-Id": this.sessionId } : {}),
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    } catch {
      throw new AgenticError(controller.signal.aborted ? ErrorCode.TIMEOUT : ErrorCode.CORS, `MCP server ${new URL(this.url).origin} is unreachable from this page (network or CORS).`);
    } finally {
      clearTimeout(timer);
    }
    if (notify) return null;
    if (!res.ok) throw new AgenticError(ErrorCode.TOOL, `MCP server answered HTTP ${res.status}`);
    this.sessionId = res.headers.get?.("Mcp-Session-Id") ?? this.sessionId;
    const type = res.headers.get?.("Content-Type") ?? "";
    const text = await res.text();
    let msg;
    if (type.includes("text/event-stream")) {
      const data = text.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim());
      msg = data.map((d) => JSON.parse(d)).find((m) => m.id === body.id);
    } else msg = JSON.parse(text);
    if (msg?.error) throw new AgenticError(ErrorCode.TOOL, `MCP error: ${msg.error.message}`);
    return msg?.result;
  }

  async ensureInitialized() {
    if (this.initialized) return;
    await this.#rpc("initialize", { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: "open-agentic-web-runtime", version: "1.0.0" } });
    await this.#rpc("notifications/initialized", null, { notify: true });
    this.initialized = true;
  }

  async listTools() {
    await this.ensureInitialized();
    return (await this.#rpc("tools/list", {}))?.tools ?? [];
  }

  async callTool(name, args) {
    await this.ensureInitialized();
    return this.#rpc("tools/call", { name, arguments: args ?? {} });
  }
}
