/**
 * 要約エンジンの評価：evals/cases/ の見本をすべて要約エンジンに通し、結果と自動チェックを一覧する。
 *   npm run eval              … すべての見本
 *   npm run eval -- 02        … 名前に「02」を含む見本だけ
 * LLM_MODE=mock なら API を呼ばない（見本の .mock.json を返すので、仕組みの確認用）。
 * 結果は evals/results/ に Markdown と JSON で保存する（git の対象外）。
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ROOT } from "../src/config.js";
import { SummaryError, summarize, type SummarizeResult } from "../src/engine/summarize.js";
import { PROMPT_VERSION } from "../src/engine/prompt.js";
import { getProvider } from "../src/llm/index.js";
import { runChecks, type CaseSpec, type Check } from "./checks.js";

const casesDir = path.join(ROOT, "evals", "cases");
const resultsDir = path.join(ROOT, "evals", "results");
const filter = process.argv[2];

interface CaseResult {
  name: string;
  description: string;
  ok: boolean;
  error?: string;
  result?: SummarizeResult;
  checks: Check[];
}

const provider = getProvider();
const names = readdirSync(casesDir)
  .filter((f) => f.endsWith(".txt"))
  .map((f) => f.slice(0, -4))
  .filter((n) => !filter || n.includes(filter))
  .sort();

if (names.length === 0) {
  console.error("見本が見つかりません（evals/cases/*.txt）");
  process.exit(1);
}

console.log(`要約エンジンの評価: ${names.length}件 / 提供元 ${provider.name} / モデル ${provider.model} / プロンプト ${PROMPT_VERSION}\n`);

const results: CaseResult[] = [];
for (const name of names) {
  const text = readFileSync(path.join(casesDir, `${name}.txt`), "utf8").replace(/\r\n?/g, "\n").trim();
  const specFile = path.join(casesDir, `${name}.json`);
  const spec: CaseSpec = existsSync(specFile) ? JSON.parse(readFileSync(specFile, "utf8")) : {};
  process.stdout.write(`- ${name} … `);
  try {
    const result = await summarize(
      {
        text,
        concepts: spec.context?.concepts ?? [],
        pastQuestions: spec.context?.past_questions ?? [],
      },
      provider,
    );
    const checks = runChecks(result.output, spec, text);
    if (result.meta.attempts > 1) {
      checks.unshift({ name: "1回目の出力", pass: false, detail: `違反のため再試行：${result.meta.firstProblems.join("、")}` });
    }
    const ok = checks.every((c) => c.pass);
    results.push({ name, description: spec.description ?? "", ok, result, checks });
    console.log(ok ? "合格" : "要確認");
  } catch (err) {
    const message = err instanceof SummaryError ? `${err.userMessage} ${err.problems.join("、")}` : String(err);
    results.push({ name, description: spec.description ?? "", ok: false, error: message, checks: [] });
    console.log("失敗");
  }
}

const report = renderReport(results);
console.log("\n" + report);

mkdirSync(resultsDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..*/, "").replace("T", "-");
writeFileSync(path.join(resultsDir, `${stamp}.md`), report, "utf8");
writeFileSync(
  path.join(resultsDir, `${stamp}.json`),
  JSON.stringify({ provider: provider.name, model: provider.model, promptVersion: PROMPT_VERSION, results }, null, 2),
  "utf8",
);
console.log(`保存しました: evals/results/${stamp}.md`);
process.exit(results.every((r) => r.ok) ? 0 : 1);

function renderReport(rs: CaseResult[]): string {
  const lines: string[] = [];
  lines.push(`# 評価結果（${provider.name} / ${provider.model} / プロンプト ${PROMPT_VERSION}）`, "");
  lines.push("| 見本 | 結果 | 質問 | 主張 | 上限 | 質問の近さ | 概念の再利用 | 期待 | 呼出 | 入力/出力トークン |");
  lines.push("|---|---|---|---|---|---|---|---|---|---|");
  for (const r of rs) {
    if (!r.result) {
      lines.push(`| ${r.name} | 失敗 | - | - | - | - | - | - | - | - |`);
      continue;
    }
    const get = (n: string) => {
      const c = r.checks.find((x) => x.name === n);
      return c ? `${c.pass ? "✓" : "✗"} ${c.detail}` : "-";
    };
    const tokens = r.result.meta.calls.reduce((a, c) => [a[0] + c.inputTokens, a[1] + c.outputTokens], [0, 0]);
    lines.push(
      `| ${r.name} | ${r.ok ? "合格" : "要確認"} | ${r.result.output.items.length} | ${r.result.output.unverified_claims.length} | ${get("上限")} | ${get("質問の近さ")} | ${get("概念の再利用")} | ${get("期待")} | ${r.result.meta.attempts} | ${tokens[0]} / ${tokens[1]} |`,
    );
  }
  lines.push("");

  for (const r of rs) {
    lines.push(`## ${r.name}${r.description ? `：${r.description}` : ""}`, "");
    if (r.error) {
      lines.push(`**失敗**：${r.error}`, "");
      continue;
    }
    const { output, meta } = r.result!;
    lines.push(`- 題：${output.conversation_title}（${output.source}）${meta.truncated ? `　※古い側を省略（残した割合 ${Math.round(meta.keptRatio * 100)}%）` : ""}`);
    for (const c of r.checks.filter((c) => !c.pass)) lines.push(`- ✗ ${c.name}：${c.detail}`);
    if (output.items.length === 0) lines.push("- 質問：なし");
    output.items.forEach((it, i) => {
      lines.push(
        `- Q${i + 1}${it.resolved ? "" : "（未解決）"}${it.repeat_of ? `［聞き直し → ${it.repeat_of}］` : ""}：${it.question}`,
        `  - 答え：${it.answer}`,
        `  - 概念：${it.concepts.join("、")}`,
      );
    });
    for (const c of output.unverified_claims) lines.push(`- 未確認：${c.claim}（${c.concepts.join("、")}）`);
    if (output.next_step) lines.push(`- 次の一歩：${output.next_step}`);
    lines.push("");
  }
  return lines.join("\n");
}
