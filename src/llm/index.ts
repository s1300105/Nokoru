import { AnthropicProvider } from "./anthropic.js";
import { MockProvider } from "./mock.js";
import type { LlmProvider } from "./types.js";

export * from "./types.js";

export const DEFAULT_MODEL = "claude-haiku-5-5";

/**
 * 環境変数から提供元を選ぶ。提供元を差し替えるときは、ここだけを直す。
 * - LLM_MODE=mock    : API を呼ばずに固定の結果を返す
 * - LLM_PROVIDER     : 提供元（今は anthropic のみ）
 * - LLM_MODEL        : モデル名（既定は claude-haiku-5-5）
 */
export function getProvider(): LlmProvider {
  if (process.env.LLM_MODE === "mock") return new MockProvider();
  const provider = process.env.LLM_PROVIDER || "anthropic";
  const model = process.env.LLM_MODEL || DEFAULT_MODEL;
  switch (provider) {
    case "anthropic":
      return new AnthropicProvider(model);
    default:
      throw new Error(`LLM_PROVIDER=${provider} にはまだ対応していません（対応: anthropic）`);
  }
}
