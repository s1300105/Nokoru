import { z } from "zod";
import { charCount } from "../normalize.js";

// 検証メッセージを日本語にする
z.config(z.locales.ja());

/**
 * 要約エンジンの出力スキーマ（これが唯一の定義）。
 * - AI に渡す JSON Schema はここから作る（summaryJsonSchema）
 * - AI の出力はここで検証する（validateSummary）
 */

const SOURCES = ["claude", "chatgpt", "gemini", "other"] as const;
const SOURCE_DESCRIPTION = "会話がどのAIのものか、本文の特徴から推定する。分からなければ other";

/** 字数を日本語の1文字=1字で数えて上限を確かめる */
const maxChars = (max: number) =>
  z.string().refine((s) => charCount(s) <= max, { message: `${max}字以内にしてください` });

const conceptList = z.array(z.string().min(1)).min(1).max(3);

export const SummarySchema = z.object({
  source: z
    .string()
    .describe(SOURCE_DESCRIPTION)
    .transform((s) => s.trim().toLowerCase())
    .pipe(z.enum(SOURCES)),
  conversation_title: z.string().min(1).max(200).describe("会話の短い題"),
  items: z
    .array(
      z.object({
        question: maxChars(60)
          .min(1)
          .describe("利用者が実際に聞いたこと。利用者の言い回しを保つ。60字以内"),
        answer: maxChars(120).min(1).describe("答えの要点。2文以内、120字以内"),
        resolved: z.boolean().describe("会話の中で答えが出たか"),
        concepts: conceptList.describe("概念名（名詞句）を1〜3個"),
        repeat_of: z
          .string()
          .nullable()
          .describe("同じ内容の過去の質問があればそのID（例: q12）。なければ null"),
      }),
    )
    .max(3)
    .describe("利用者の質問。最大3件。後で思い出す価値が高い順"),
  unverified_claims: z
    .array(
      z.object({
        claim: maxChars(80).min(1).describe("AIが根拠や出典を示さずに述べた主張。80字以内"),
        concepts: conceptList.describe("関連する概念名を1〜3個"),
      }),
    )
    .max(3)
    .describe("最大3件"),
  next_step: z.string().describe("次にやること1つ。なければ空文字"),
});

export type SummaryOutput = z.output<typeof SummarySchema>;
export type SummaryItem = SummaryOutput["items"][number];

/**
 * AI に渡す JSON Schema。
 * source は検証時に小文字へそろえるが、AI には説明つきの enum として渡す。
 */
export function summaryJsonSchema(): Record<string, unknown> {
  const schema = z.toJSONSchema(SummarySchema, { io: "output", target: "draft-2020-12" }) as Record<
    string,
    any
  >;
  delete schema.$schema;
  schema.properties.source = {
    type: "string",
    enum: [...SOURCES],
    description: SOURCE_DESCRIPTION,
  };
  return schema;
}

export type ValidationResult =
  | { ok: true; value: SummaryOutput }
  | { ok: false; problems: string[] };

/** AI の出力を検証する。違反があれば、AI にそのまま伝えられる短い説明の一覧を返す。 */
export function validateSummary(data: unknown): ValidationResult {
  const result = SummarySchema.safeParse(data);
  if (result.success) return { ok: true, value: result.data };
  const problems = result.error.issues.map((issue) => {
    const where = issue.path.length ? issue.path.join(".") : "（全体）";
    return `${where}: ${issue.message}`;
  });
  return { ok: false, problems };
}
