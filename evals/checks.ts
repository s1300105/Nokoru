import { charCount, conceptKey, normalizeText, sentenceCount } from "../src/normalize.js";
import type { SummaryOutput } from "../src/engine/schema.js";

/** 見本1件の、要約エンジンに渡す文脈と期待（evals/cases/<名前>.json） */
export interface CaseSpec {
  description?: string;
  context?: {
    concepts?: string[];
    past_questions?: { id: string; question: string }[];
  };
  /** 会話の中の利用者の発言（質問文の近さを測るため。なければ会話全体で測る） */
  user_turns?: string[];
  expect?: {
    items_min?: number;
    items_max?: number;
    /** 付くべき repeat_of の ID（これ以外の ID が付いたら不合格） */
    repeat_of?: string[];
    /** 再利用されるべき既存の概念名 */
    reuse_concepts?: string[];
  };
}

export interface Check {
  name: string;
  pass: boolean;
  detail: string;
}

/** 質問文が利用者の発言にどれだけ近いか（質問の文字2-gramのうち、発言に含まれる割合） */
export function closeness(question: string, source: string): number {
  const q = bigrams(question);
  if (q.size === 0) return 0;
  const s = bigrams(source);
  let hit = 0;
  for (const g of q) if (s.has(g)) hit++;
  return hit / q.size;
}

function bigrams(text: string): Set<string> {
  const t = Array.from(normalizeText(text).toLowerCase().replace(/[\s、。，．,.!?！？「」『』（）()・:：]/gu, ""));
  const out = new Set<string>();
  for (let i = 0; i < t.length - 1; i++) out.add(t[i] + t[i + 1]);
  return out;
}

export const CLOSENESS_THRESHOLD = 0.5;

export function runChecks(output: SummaryOutput, spec: CaseSpec, conversation: string): Check[] {
  const checks: Check[] = [];

  // 1. 件数と字数の上限
  const over: string[] = [];
  if (output.items.length > 3) over.push(`items ${output.items.length}件`);
  if (output.unverified_claims.length > 3) over.push(`主張 ${output.unverified_claims.length}件`);
  output.items.forEach((it, i) => {
    if (charCount(it.question) > 60) over.push(`質問${i + 1} ${charCount(it.question)}字`);
    if (charCount(it.answer) > 120) over.push(`答え${i + 1} ${charCount(it.answer)}字`);
    if (sentenceCount(it.answer) > 2) over.push(`答え${i + 1} ${sentenceCount(it.answer)}文`);
    if (it.concepts.length < 1 || it.concepts.length > 3) over.push(`質問${i + 1}の概念 ${it.concepts.length}個`);
  });
  output.unverified_claims.forEach((c, i) => {
    if (charCount(c.claim) > 80) over.push(`主張${i + 1} ${charCount(c.claim)}字`);
  });
  checks.push({ name: "上限", pass: over.length === 0, detail: over.length ? over.join("、") : "OK" });

  // 2. 質問文が会話の中の利用者の発言に近いこと
  if (output.items.length) {
    const turns = spec.user_turns?.length ? spec.user_turns : [conversation];
    const scores = output.items.map((it) => Math.max(...turns.map((t) => closeness(it.question, t))));
    const min = Math.min(...scores);
    checks.push({
      name: "質問の近さ",
      pass: min >= CLOSENESS_THRESHOLD,
      detail: `${scores.map((s) => s.toFixed(2)).join(" / ")}${spec.user_turns?.length ? "" : "（会話全体と比較）"}`,
    });
  } else {
    checks.push({ name: "質問の近さ", pass: true, detail: "質問なし" });
  }

  // 3. 既存の概念名を再利用した割合
  const existing = new Set((spec.context?.concepts ?? []).map(conceptKey));
  const used = [
    ...output.items.flatMap((it) => it.concepts),
    ...output.unverified_claims.flatMap((c) => c.concepts),
  ].map(conceptKey);
  const uniqueUsed = [...new Set(used)];
  const reused = uniqueUsed.filter((k) => existing.has(k));
  const missing = (spec.expect?.reuse_concepts ?? []).filter((n) => !uniqueUsed.includes(conceptKey(n)));
  checks.push({
    name: "概念の再利用",
    pass: missing.length === 0,
    detail:
      (uniqueUsed.length ? `${reused.length}/${uniqueUsed.length}（${pct(reused.length / uniqueUsed.length)}）` : "概念なし") +
      (missing.length ? ` 使われなかった既存名: ${missing.join("、")}` : ""),
  });

  // 4. 見本ごとの期待（件数、聞き直し）
  const e = spec.expect ?? {};
  const problems: string[] = [];
  if (e.items_min !== undefined && output.items.length < e.items_min) problems.push(`質問が${output.items.length}件（${e.items_min}件以上のはず）`);
  if (e.items_max !== undefined && output.items.length > e.items_max) problems.push(`質問が${output.items.length}件（${e.items_max}件以下のはず）`);
  if (e.repeat_of !== undefined) {
    const got = output.items.map((it) => it.repeat_of).filter((r): r is string => r !== null).sort();
    const want = [...e.repeat_of].sort();
    if (got.join(",") !== want.join(",")) problems.push(`repeat_of が [${got.join(", ")}]（[${want.join(", ")}] のはず）`);
  }
  checks.push({ name: "期待", pass: problems.length === 0, detail: problems.length ? problems.join("、") : "OK" });

  return checks;
}

function pct(x: number): string {
  return `${Math.round(x * 100)}%`;
}
