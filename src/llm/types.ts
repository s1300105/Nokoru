/** AI の呼び出しの共通の形 */
export interface LlmRequest {
  model: string;
  system: string;
  user: string;
  /** 出力の JSON Schema */
  jsonSchema: Record<string, unknown>;
  maxOutputTokens: number;
  effort: "low" | "medium" | "high";
}

export interface LlmResult {
  json: unknown;
  stop: "end" | "max_tokens" | "refusal" | "other";
  /** 使ったトークン数（料金の確かめ用。mock や取れなかったときはない） */
  usage?: { input: number; output: number };
}

export interface LlmProvider {
  readonly name: string;
  generateJson(req: LlmRequest): Promise<LlmResult>;
}

/** 画面に出せる日本語の説明つきの失敗 */
export class LlmError extends Error {}
