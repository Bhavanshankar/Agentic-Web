// Where the visitor's provider settings (including the API key) live.
// NFR-PRI-004: documented in docs/SECURITY_AND_DATA.md.
//  - Default: sessionStorage of THIS origin — cleared when the tab closes.
//  - Opt-in:  localStorage of THIS origin — survives restarts until "Forget".
// The key is never written to cookies, URLs, the trace, or any other origin.
const KEY = "oaw.provider.v1";
const DEFAULTS = Object.freeze({ provider: "demo", model: "demo-scripted", baseUrl: "", apiKey: "", persist: "session" });

const stores = () => ({ session: globalThis.sessionStorage, local: globalThis.localStorage });

export function loadSettings() {
  const { session, local } = stores();
  for (const s of [session, local]) {
    try {
      const raw = s?.getItem(KEY);
      if (raw) return { ...DEFAULTS, ...JSON.parse(raw) };
    } catch {
      /* corrupted entry: ignore */
    }
  }
  return { ...DEFAULTS };
}

export function saveSettings(settings) {
  clearSettings();
  const target = settings.persist === "local" ? stores().local : stores().session;
  target?.setItem(KEY, JSON.stringify({ ...DEFAULTS, ...settings }));
}

export function clearSettings() {
  const { session, local } = stores();
  session?.removeItem(KEY);
  local?.removeItem(KEY);
}
