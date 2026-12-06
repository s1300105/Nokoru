import { LlmError, getProvider, type LlmProvider, type LlmRequest } from "../llm/index.js";
import { PROMPT_VERSION, SYSTEM_PROMPT, buildRetryNote, buildUserMessage } from "./prompt.js";
import { summaryJsonSchema, validateSummary, type SummaryOutput } from "./schema.js";

/** 1回の呼び出しの入力の上限（Claude Haiku 5.5 は 10万トークンを超えると料金の区分が上がる） */
export const MAX_INPUT_TOKENS = 80_000;
/** 出力の上限（考える分も含む） */
export const MAX_OUTPUT_TOKENS = 16_000;
/** 入力に含める既存の概念名と過去の質問の数 */
export const MAX_CONTEXT_CONCEPTS = 300;
export const MAX_CONTEXT_QUESTIONS = 300;

export interface SummarizeInput {
  text: string;
  /** 既存の概念名（使用頻度順） */
  concepts: string[];
  /** 過去の質問（新しい順）。id は "q12" の形 */
  pastQuestions: { id: string; question: string }[];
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

export interface SummarizeMeta {
  provider: string;
  model: string;
  promptVersion: string;
  /** 長すぎて古い側を省いたか */
  truncated: boolean;
  /** 残した割合（0〜1、文字数で） */
  keptRatio: number;
  /** 呼び出した回数（再試行したら 2） */
  attempts: number;
  /** 1回目の出力の違反（再試行しなかったら空） */
  firstProblems: string[];
  /** 過去の質問の一覧にない repeat_of を null にした数 */
  droppedRepeatRefs: number;
  calls: CallRecord[];
}

export interface SummarizeResult {
  output: SummaryOutput;
  meta: SummarizeMeta;
}

/** まとめを作れなかったとき（画面にそのまま出せる説明を持つ） */
export class SummaryError extends Error {
  constructor(
    public readonly userMessage: string,
    public readonly calls: CallRecord[] = [],
    public readonly problems: string[] = [],
  ) {
    super(userMessage);
    this.name = "SummaryError";
  }
}

export async function summarize(
  input: SummarizeInput,
  provider: LlmProvider = getProvider(),
): Promise<SummarizeResult> {
  const calls: CallRecord[] = [];
  try {
    return await run(input, provider, calls);
  } catch (err) {
    // 呼び出しそのものの失敗も、それまでの呼び出し記録と一緒に返す
    if (err instanceof LlmError) throw new SummaryError(err.userMessage, calls);
    throw err;
  }
}

async function run(input: SummarizeInput, provider: LlmProvider, calls: CallRecord[]): Promise<SummarizeResult> {
  const concepts = input.concepts.slice(0, MAX_CONTEXT_CONCEPTS);
  const pastQuestions = input.pastQuestions.slice(0, MAX_CONTEXT_QUESTIONS);
  const jsonSchema = summaryJsonSchema();

  const makeRequest = (conversation: string, truncated: boolean): LlmRequest => ({
    system: SYSTEM_PROMPT,
    user: [buildUserMessage({ conversation, concepts, pastQuestions, truncated })],
    jsonSchema,
    maxOutputTokens: MAX_OUTPUT_TOKENS,
  });

  const fitted = await fitToLimit(input.text, makeRequest, provider);
  const req = makeRequest(fitted.conversation, fitted.truncated);

  let firstProblems: string[] = [];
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
      throw new SummaryError(
        "AI がこの会話のまとめを断りました（安全上の判定）。内容を見直して、もう一度お試しください。",
        calls,
      );
    }

    if (res.json === undefined) {
      problems = [
        res.stop === "max_tokens"
          ? "出力が長すぎて途中で切れ、JSON として読めませんでした"
          : "出力が JSON として読めませんでした",
      ];
    } else {
      const v = validateSummary(res.json);
      if (v.ok) {
        record.ok = true;
        const { output, dropped } = dropUnknownRepeatRefs(v.value, pastQuestions);
        return {
          output,
          meta: {
            provider: provider.name,
            model: provider.model,
            promptVersion: PROMPT_VERSION,
            truncated: fitted.truncated,
            keptRatio: fitted.keptRatio,
            attempts: attempt,
            firstProblems,
            droppedRepeatRefs: dropped,
            calls,
          },
        };
      }
      problems = v.problems;
    }

    record.error = problems.join(" / ");
    if (attempt === 1) {
      firstProblems = problems;
      // 違反の内容を添えて、もう一度だけ頼む
      req.user = [req.user[0], buildRetryNote(problems)];
    }
  }

  throw new SummaryError(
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
  if (budget <= 0) {
    throw new SummaryError("過去の質問と概念の一覧だけで入力の上限を超えています。開発者に知らせてください。");
  }

  let conversation = text;
  for (let i = 0; i < 5; i++) {
    const convTokens = Math.max(1, total - overhead);
    const keep = Math.floor(conversation.length * (budget / convTokens) * (0.97 - i * 0.05));
    conversation = keepNewest(conversation, keep);
    total = await provider.countInputTokens(makeRequest(conversation, true));
    if (total <= MAX_INPUT_TOKENS) {
      return { conversation, truncated: true, keptRatio: conversation.length / text.length };
    }
  }
  throw new SummaryError("会話が長すぎて、上限の中に収められませんでした。会話を分けて貼り付けてください。");
}

/** 末尾から keep 文字を残す。行の途中から始まらないよう、最初の改行の後ろから使う */
export function keepNewest(text: string, keep: number): string {
  if (keep >= text.length) return text;
  let cut = text.slice(text.length - Math.max(0, keep));
  const nl = cut.indexOf("\n");
  if (nl >= 0 && nl < 200) cut = cut.slice(nl + 1);
  return cut;
}

function dropUnknownRepeatRefs(
  output: SummaryOutput,
  pastQuestions: { id: string }[],
): { output: SummaryOutput; dropped: number } {
  const ids = new Set(pastQuestions.map((q) => q.id));
  let dropped = 0;
  const items = output.items.map((item) => {
    if (item.repeat_of !== null && !ids.has(item.repeat_of.trim())) {
      dropped++;
      return { ...item, repeat_of: null };
    }
    return item.repeat_of === null ? item : { ...item, repeat_of: item.repeat_of.trim() };
  });
  return { output: { ...output, items }, dropped };
}
