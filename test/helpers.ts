import type { LlmProvider, LlmRequest, LlmResult } from "../src/llm/types.js";

/** 決めた順に出力を返す偽の提供元（テスト用） */
export class FakeProvider implements LlmProvider {
  readonly name = "fake";
  readonly model = "fake-model";
  requests: LlmRequest[] = [];
  counts: number[] = [];

  constructor(
    private outputs: unknown[],
    /** 入力トークン数の数え方（既定は文字数） */
    private counter: (req: LlmRequest) => number = (req) => (req.system + req.user.join("")).length,
  ) {}

  async generateJson(req: LlmRequest): Promise<LlmResult> {
    this.requests.push(structuredClone(req));
    const next = this.outputs.length > 1 ? this.outputs.shift() : this.outputs[0];
    return {
      json: next,
      rawText: JSON.stringify(next),
      stop: "end",
      usage: { inputTokens: 100, outputTokens: 20 },
    };
  }

  async countInputTokens(req: LlmRequest): Promise<number> {
    const n = this.counter(req);
    this.counts.push(n);
    return n;
  }
}

export function validOutput(overrides: Record<string, unknown> = {}) {
  return {
    source: "claude",
    conversation_title: "テストの会話",
    items: [
      {
        question: "SQLiteのWALモードって何？",
        answer: "変更を別ファイルに追記する方式。",
        resolved: true,
        concepts: ["SQLite", "WALモード"],
        repeat_of: null,
      },
    ],
    unverified_claims: [],
    next_step: "",
    ...overrides,
  };
}
