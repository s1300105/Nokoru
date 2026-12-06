import { LlmError, getProvider, type LlmProvider, type LlmRequest } from "../llm/index.js";
import { PROMPT_VERSION, SYSTEM_PROMPT, buildRetryNote, buildUserMessage, type PromptMountain, type PromptNode } from "./prompt.js";
import { checkRefs, engineJsonSchema, validateShape, type EngineOutput, type RefContext } from "./schema.js";

/** 1回の呼び出しの入力の上限（Claude Haiku 5.5 は 10万トークンを超えると料金の区分が上がる） */
export const MAX_INPUT_TOKENS = 80_000;
/** 出力の上限（考える分も含む） */
export const MAX_OUTPUT_TOKENS = 16_000;

export interface EngineInput {
  text: string;
  nodes: PromptNode[];
  mountains: PromptMountain[];
}

export interface CallRecord {
  provider: string;
  model: string;
  promptVersion: string;
  attempt: number;
  inputTokens: number;
  outputTokens: number;
  ok: boolean;
  error: string | null;
}

export interface EngineMeta {
  provider: string;
  model: string;
  promptVersion: string;
  truncated: boolean;
  /** 残した割合（0〜1、文字数で） */
  keptRatio: number;
  attempts: number;
  /** 黙って外した参照の数 */
  dropped: number;
  calls: CallRecord[];
}

/** まとめを作れなかったとき（画面にそのまま出せる説明を持つ） */
export class EngineError extends Error {
  constructor(
    public readonly userMessage: string,
    public readonly calls: CallRecord[] = [],
    public readonly problems: string[] = [],
  ) {
    super(userMessage);
    this.name = "EngineError";
  }
}

/** 要約エンジン：会話を部品に切り出し、ノードの枠に入れる案を作る */
export async function runEngine(
  input: EngineInput,
  provider: LlmProvider = getProvider(),
): Promise<{ output: EngineOutput; meta: EngineMeta }> {
  const calls: CallRecord[] = [];
  try {
    return await run(input, provider, calls);
  } catch (err) {
    if (err instanceof LlmError) throw new EngineError(err.userMessage, calls);
    throw err;
  }
}

function refContext(input: EngineInput): RefContext {
  const nodes = new Map(input.nodes.map((n) => [n.ref, n.kind]));
  const parts = new Map<string, string>();
  for (const n of input.nodes) for (const s of n.slots ?? []) for (const p of s.parts) parts.set(p.ref, n.ref);
  return { nodes, mountains: new Set(input.mountains.map((m) => m.ref)), parts };
}

async function run(input: EngineInput, provider: LlmProvider, calls: CallRecord[]) {
  const jsonSchema = engineJsonSchema();
  const ctx = refContext(input);
  const makeRequest = (conversation: string, truncated: boolean): LlmRequest => ({
    system: SYSTEM_PROMPT,
    user: [buildUserMessage({ conversation, nodes: input.nodes, mountains: input.mountains, truncated })],
    jsonSchema,
    maxOutputTokens: MAX_OUTPUT_TOKENS,
  });

  const fitted = await fitToLimit(input.text, makeRequest, provider);
  const req = makeRequest(fitted.conversation, fitted.truncated);
  let problems: string[] = [];

  for (let attempt = 1; attempt <= 2; attempt++) {
    const res = await provider.generateJson(req);
    const record: CallRecord = {
      provider: provider.name,
      model: provider.model,
      promptVersion: PROMPT_VERSION,
      attempt,
      inputTokens: res.usage.inputTokens,
      outputTokens: res.usage.outputTokens,
      ok: false,
      error: null,
    };
    calls.push(record);

    if (res.stop === "refusal") {
      record.error = "refusal";
      throw new EngineError("AI がこの会話のまとめを断りました（安全上の判定）。内容を見直して、もう一度お試しください。", calls);
    }

    if (res.json === undefined) {
      problems = [res.stop === "max_tokens" ? "出力が長すぎて途中で切れ、JSON として読めませんでした" : "出力が JSON として読めませんでした"];
    } else {
      const shape = validateShape(res.json);
      if (shape.ok) {
        const checked = checkRefs(shape.value, ctx);
        if (checked.problems.length === 0) {
          record.ok = true;
          return {
            output: checked.output,
            meta: {
              provider: provider.name,
              model: provider.model,
              promptVersion: PROMPT_VERSION,
              truncated: fitted.truncated,
              keptRatio: fitted.keptRatio,
              attempts: attempt,
              dropped: checked.dropped,
              calls,
            },
          };
        }
        problems = checked.problems;
      } else {
        problems = shape.problems;
      }
    }

    record.error = problems.join(" / ");
    // 違反の内容を添えて、もう一度だけ頼む
    if (attempt === 1) req.user = [req.user[0], buildRetryNote(problems)];
  }

  throw new EngineError(
    "AI の出力が決まった形になりませんでした（2回試しました）。保存はしていません。もう一度「まとめる」を押してください。",
    calls,
    problems,
  );
}

/** 入力が上限を超えるなら、会話の古い側を省いて新しい側を残す */
async function fitToLimit(
  text: string,
  makeRequest: (conversation: string, truncated: boolean) => LlmRequest,
  provider: LlmProvider,
): Promise<{ conversation: string; truncated: boolean; keptRatio: number }> {
  let total = await provider.countInputTokens(makeRequest(text, false));
  if (total <= MAX_INPUT_TOKENS) return { conversation: text, truncated: false, keptRatio: 1 };

  const overhead = await provider.countInputTokens(makeRequest("", true));
  const budget = MAX_INPUT_TOKENS - overhead - 500;
  if (budget <= 0) throw new EngineError("既存のノードの一覧だけで入力の上限を超えています。開発者に知らせてください。");

  let conversation = text;
  for (let i = 0; i < 5; i++) {
    const convTokens = Math.max(1, total - overhead);
    const keep = Math.floor(conversation.length * (budget / convTokens) * (0.97 - i * 0.05));
    conversation = keepNewest(conversation, keep);
    total = await provider.countInputTokens(makeRequest(conversation, true));
    if (total <= MAX_INPUT_TOKENS) return { conversation, truncated: true, keptRatio: conversation.length / text.length };
  }
  throw new EngineError("会話が長すぎて、上限の中に収められませんでした。会話を分けて貼り付けてください。");
}

/** 末尾から keep 文字を残す。行の途中から始まらないよう、最初の改行の後ろから使う */
export function keepNewest(text: string, keep: number): string {
  if (keep >= text.length) return text;
  let cut = text.slice(text.length - Math.max(0, keep));
  const nl = cut.indexOf("\n");
  if (nl >= 0 && nl < 200) cut = cut.slice(nl + 1);
  return cut;
}
