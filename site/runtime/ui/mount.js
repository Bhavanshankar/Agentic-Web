// Runtime mount point (doc §12.1). The page calls mountAgent() after its own
// content is interactive, so the website stays usable while the agent loads
// (NFR-PER-001/002).
import { AgenticRuntime } from "../engine/agentic-runtime.js";
import { AgentPanel } from "./agent-panel.js";
import { confirmDialog, consentDialog } from "./dialogs.js";
import { loadSettings } from "./settings-store.js";
import { toUserMessage } from "../core/errors.js";

export async function mountAgent({ root, launcher, siteBase = new URL("./", location.href).href }) {
  const saved = loadSettings();
  const runtime = await AgenticRuntime.create({
    siteBase,
    hooks: { confirm: confirmDialog, consent: consentDialog },
    provider: { provider: "demo" },
  });
  if (saved.provider !== "demo") {
    try {
      runtime.setProvider(saved);
    } catch (err) {
      console.warn("Saved provider settings are invalid; using demo mode.", toUserMessage(err));
    }
  }
  const panel = new AgentPanel({ root, launcher, runtime });
  registerWebMcp(runtime);
  globalThis.__agenticRuntime = runtime; // for debugging in DevTools only; holds no key in readable form
  return { runtime, panel };
}

/**
 * WebMCP (experimental browser API): if the browser exposes navigator.modelContext,
 * offer the site's actions to browser-level agents too — through the SAME guard
 * chain (schema validation, confirmation, stale-state checks). FR-MCP-001/002.
 */
function registerWebMcp(runtime) {
  const mc = globalThis.navigator?.modelContext;
  if (!mc || typeof mc.registerTool !== "function") return;
  for (const a of runtime.actionRegistry.list()) {
    try {
      mc.registerTool({
        name: `website_${a.name}`,
        description: `${a.description} (${a.effect})`,
        inputSchema: runtime.actionRegistry.get(a.name).inputSchema,
        execute: async (args) => runtime.invokeSiteAction(a.name, args),
      });
    } catch (err) {
      console.warn("WebMCP registration failed for", a.name, err?.message);
    }
  }
  runtime.trace.record("webmcp_registered", { tools: runtime.actionRegistry.names() });
}
