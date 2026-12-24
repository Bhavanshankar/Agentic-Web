// Loads an approved peer network and runs it HERE, in the caller's browser, with
// the caller's provider, model policy and budget (spec §3.2, FR-PEER-006/007,
// AC-011). Called only after PeerPolicyGuard, CycleGuard and ConsentGuard pass.
import { parseNetworkUrl } from "../network/network-loader.js";
import { filterSlyData } from "./run-context.js";

export class PeerRunner {
  constructor({ loader, executor }) {
    this.loader = loader;
    this.executor = executor;
    this.cache = new Map(); // url -> {model, manifest}; consent is still asked per session-origin
  }

  async run(ref, request, ctx, { allowedSlyFields = [] } = {}) {
    const target = parseNetworkUrl(ref.url);
    let loaded = this.cache.get(target.url);
    if (!loaded) {
      loaded = await this.loader.loadNetwork({
        base: target.base,
        networkName: target.networkName,
        actionNames: [], // the peer's own site actions never come along (FR-PEER-007)
        allowMissingActions: true,
        expectOrigin: target.origin,
      });
      this.cache.set(target.url, loaded);
    }
    const { model, manifest } = loaded;
    if (manifest.llm_router) {
      ctx.trace.record("peer_router_ignored", {
        origin: target.origin,
        note: "The partner manifest declares an LLM router; it is informational only and cannot replace the caller's router (spec §4).",
      });
    }
    const child = ctx.child({
      depth: ctx.depth + 1,
      chain: [...ctx.chain, target.url],
      slyData: filterSlyData(ctx.slyData, allowedSlyFields),
      isPeer: true,
    });
    ctx.trace.record("peer_start", { network: model.name, origin: target.origin, hash: model.hash, slyFields: Object.keys(child.slyData) });
    const answer = await this.executor.runPeerFront(model, request, child);
    return {
      status: "succeeded",
      result: {
        answer: answer.text,
        verified: answer.verified,
        informational_only: true,
        note: "Partner answer — information only. The partner cannot complete transactions on this site or on its own site from here.",
      },
      provenance: { network: model.name, origin: target.origin, url: target.url, hash: model.hash },
    };
  }
}
