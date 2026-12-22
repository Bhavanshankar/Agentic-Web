// GoF STRATEGY: the interchangeable inference algorithm.
// The agent executor only knows this interface, so OpenAI, OpenRouter, Otari,
// a self-hosted gateway, the free demo model or a scripted test model can be
// swapped without touching agent definitions (NFR-INT-003, NFR-POR-001).
//
// Request:  { messages, tools, settings: {temperature, seed, maxTokens}, signal }
//           messages/tools use the OpenAI chat-completions shape.
// Response: { content, toolCalls: [{id, name, arguments}], usage: {input, output, cached}, model, finishReason }

export class LlmProvider {
  get id() {
    throw new Error("abstract");
  }
  get label() {
    return this.id;
  }
  get model() {
    throw new Error("abstract");
  }
  get baseUrl() {
    return "";
  }
  /** True for providers that are not real AI (demo/scripted). Shown to visitors (NFR-USA-004). */
  get isSimulated() {
    return false;
  }
  async complete(_request) {
    throw new Error("abstract");
  }
  async testConnection() {
    return { ok: true, message: "No connection test for this provider." };
  }
  describe() {
    return { id: this.id, label: this.label, model: this.model, baseUrl: this.baseUrl, simulated: this.isSimulated };
  }
}
