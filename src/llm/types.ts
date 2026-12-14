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
  usage?: TokenUse;
}

/** 1回の呼び出しで使ったトークン数 */
export interface TokenUse {
  input: number;
  output: number;
}

export interface LlmProvider {
  readonly name: string;
  generateJson(req: LlmRequest): Promise<LlmResult>;
}

/** 画面に出せる日本語の説明つきの失敗 */
export class LlmError extends Error {}

/**
 * 利用の上限に達したので、AI を呼ばなかった（src/usage.ts）。
 * LlmError の一種なので、AI を使えないときの代わりの動き（近さで分ける、つながりはあとで作る、など）は、そのまま働く。
 * 追加とテストは代わりの動きをせず、この文を画面に出して断る。
 */
export class LimitError extends LlmError {
  constructor(
    /** どの上限か（all は全体） */
    readonly scope: "add" | "quiz" | "analysis" | "all",
    message: string,
  ) {
    super(message);
  }
}
