import { config } from "../config.js";
import { AnthropicProvider } from "./anthropic.js";
import type { Task } from "./tasks.js";
import { LlmError, type LlmProvider } from "./types.js";

export { LlmError } from "./types.js";

/**
 * AI に仕事を頼む窓口。mock のときは API を呼ばず、仕事ごとの決まった規則で返す。
 */
export interface Llm {
  readonly mode: "live" | "mock";
  modelFor(task: Task<never, unknown>): string;
  run<I, O>(task: Task<I, O>, input: I): Promise<O>;
}

export function createLlm(mode = config.llmMode, provider: LlmProvider = new AnthropicProvider()): Llm {
  return {
    mode,
    modelFor: (task) => (mode === "mock" ? "mock" : task.heavy ? config.explainModel : config.model),
    async run<I, O>(task: Task<I, O>, input: I): Promise<O> {
      if (mode === "mock") return task.mock(input);
      const res = await provider.generateJson({
        model: task.heavy ? config.explainModel : config.model,
        system: task.system,
        user: task.user(input),
        jsonSchema: task.schema,
        maxOutputTokens: task.maxTokens,
        effort: task.effort,
      });
      if (res.stop === "refusal") throw new LlmError("AI がこの依頼を断りました。内容を変えて、もう一度お試しください。");
      if (res.stop === "max_tokens") throw new LlmError("AI の返事が長すぎて途中で切れました。もう一度お試しください。");
      try {
        return task.check(res.json);
      } catch {
        throw new LlmError("AI の返事の形が想定と違いました。もう一度お試しください。");
      }
    },
  };
}
