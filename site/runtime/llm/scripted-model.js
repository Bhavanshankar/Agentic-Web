// Concrete STRATEGY used by unit tests and the in-browser self-test.
// It replays a fixed script of model turns, so harness behaviour can be tested
// deterministically and for free. It also records every request it receives,
// which lets tests prove what was (and was not) sent to the model.
import { LlmProvider } from "./llm-provider.js";

let callSeq = 0;

export class ScriptedModel extends LlmProvider {
  /**
   * @param {Array<object|function>} steps each step is
   *   {content: "text"} | {toolCalls: [{name, args}]} | (request) => step
   */
  constructor(steps = [], { model = "scripted-test" } = {}) {
    super();
    this.steps = [...steps];
    this.requests = [];
    this._model = model;
  }
  get id() {
    return "scripted";
  }
  get label() {
    return "Scripted test model";
  }
  get model() {
    return this._model;
  }
  get isSimulated() {
    return true;
  }
  async complete(request) {
    this.requests.push(structuredClone({ messages: request.messages, tools: request.tools }));
    let step = this.steps.shift();
    if (typeof step === "function") step = step(request);
    if (!step) step = { content: "(script exhausted)" };
    if (step.throws) throw step.throws;
    return {
      content: step.content ?? null,
      toolCalls: (step.toolCalls ?? []).map((c) => ({
        id: `call_${++callSeq}`,
        name: c.name,
        arguments: typeof c.args === "string" ? c.args : JSON.stringify(c.args ?? {}),
      })),
      usage: step.usage ?? { input: 100, output: 20, cached: 0 },
      model: this._model,
      finishReason: step.toolCalls ? "tool_calls" : "stop",
    };
  }
}
