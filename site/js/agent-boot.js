// Loads the agent runtime only after the page is usable (NFR-PER-001/002).
// If the runtime fails to load, the website keeps working and the launcher
// explains why (FR-RUN-007).
const launcher = document.getElementById("agent-launcher");
const root = document.getElementById("agent-root");

async function boot() {
  if (location.protocol === "file:") {
    launcher.textContent = "Assistant needs http:// — run `npm start`";
    return;
  }
  try {
    const { mountAgent } = await import("../runtime/ui/mount.js");
    await mountAgent({ root, launcher });
  } catch (err) {
    console.error("Agent runtime failed to start:", err);
    launcher.disabled = true;
    launcher.textContent = "Assistant unavailable";
    launcher.title = String(err?.message ?? err);
  }
}

const idle = globalThis.requestIdleCallback ?? ((fn) => setTimeout(fn, 1));
if (document.readyState === "complete") idle(boot);
else addEventListener("load", () => idle(boot), { once: true });
