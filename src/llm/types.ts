/**
 * AI の呼び出しの共通の形。提供元を増やすときは、この形を満たすモジュールを1つ足し、
 * index.ts の getProvider() に1行足す。
 */
export interface LlmRequest {
  system: string;
  /** 利用者メッセージ（複数あれば順に連結して1つのメッセージとして送る） */
  user: string[];
  /** 出力の JSON Schema（提供元ごとの制約への合わせ込みは各モジュールで行う） */
  jsonSchema: Record<string, unknown>;
  maxOutputTokens: number;
}

export interface LlmUsage {
  inputTokens: number;
  outputTokens: number;
}

export interface LlmResult {
  /** 出力の JSON（JSON として読めなければ undefined） */
  json: unknown;
  rawText: string;
  /** 終了理由。正常終了は "end" */
  stop: "end" | "max_tokens" | "refusal" | "other";
  usage: LlmUsage;
}

export interface LlmProvider {
  /** 提供元の名前（例 anthropic、mock） */
  readonly name: string;
  /** モデル名 */
  readonly model: string;
  generateJson(req: LlmRequest): Promise<LlmResult>;
  /** 入力トークン数を数える（料金の区分を超えないようにするため） */
  countInputTokens(req: LlmRequest): Promise<number>;
}

/** AI の呼び出しそのものが失敗したとき（キーがない、通信できない、など） */
export class LlmError extends Error {
  constructor(
    /** 画面に出す日本語の説明 */
    public readonly userMessage: string,
    options?: { cause?: unknown },
  ) {
    super(userMessage, options);
    this.name = "LlmError";
  }
}
