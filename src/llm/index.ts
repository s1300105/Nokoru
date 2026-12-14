import { config } from "../config.js";
import { AnthropicProvider } from "./anthropic.js";
import { promptOf, type Task } from "./tasks.js";
import { LlmError, type LlmProvider, type TokenUse } from "./types.js";
import { t } from "../i18n.js";

export { LimitError, LlmError } from "./types.js";
export type { TokenUse } from "./types.js";

/**
 * AI に仕事を頼む窓口。mock のときは API を呼ばず、仕事ごとの決まった規則で返す。
 */
export interface Llm {
  readonly mode: "live" | "mock";
  modelFor(task: Task<never, unknown>): string;
  /** used は、実際に使ったトークン数を受け取る（利用の記録用。mock では呼ばれない） */
  run<I, O>(task: Task<I, O>, input: I, used?: (u: TokenUse) => void): Promise<O>;
}

export function createLlm(mode = config.llmMode, provider: LlmProvider = new AnthropicProvider()): Llm {
  return {
    mode,
    modelFor: (task) => (mode === "mock" ? "mock" : task.heavy ? config.explainModel : config.model),
    async run<I, O>(task: Task<I, O>, input: I, used?: (u: TokenUse) => void): Promise<O> {
      if (mode === "mock") return task.mock(input);
      // 指示は、使う人の言語のものを選ぶ（AI にも、その言語で書いてもらう）
      const p = promptOf(task);
      const res = await provider.generateJson({
        model: task.heavy ? config.explainModel : config.model,
        system: p.system,
        user: p.user(input),
        jsonSchema: p.schema,
        maxOutputTokens: task.maxTokens,
        effort: task.effort,
      });
      // 返事が使えなかったとき（断られた・途中で切れた）も、使った分は数える
      if (res.usage) used?.(res.usage);
      if (res.stop === "refusal") throw new LlmError(t("AI がこの依頼を断りました。内容を変えて、もう一度お試しください。"));
      if (res.stop === "max_tokens") throw new LlmError(t("AI の返事が長すぎて途中で切れました。もう一度お試しください。"));
      try {
        return p.check(res.json, input);
      } catch {
        throw new LlmError(t("AI の返事の形が想定と違いました。もう一度お試しください。"));
      }
    },
  };
}
