/**
 * Wakeline の 6 つの AI の仕事を、本物の AI で動かし、答えと料金を見る。
 *   npx tsx scripts/try-ai.ts            （Anthropic の API を呼ぶ。料金がかかる：全部で 1 セントほど）
 *   npx tsx scripts/try-ai.ts --mock     （API を呼ばずに流れだけ確かめる）
 *
 * 材料は試し用の聞いたこと（public/samples/chatgpt-export.json）と、npm run demo と同じ作り話のノート。
 * ふだんのデータ（data/pg）には触らない。
 * 結果は data/try-ai/<日時>.md と .json に書く（data/ はコミットしない）。
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { config, ROOT, today } from "../src/config.js";
import { parseFile, parsePaste, type RawConv } from "../src/convs/parse.js";
import { maskPii } from "../src/convs/pii.js";
import { convForAi } from "../src/convs/store.js";
import { setDefaultLang } from "../src/lang.js";
import { createLlm } from "../src/llm/index.js";
import { AnthropicProvider } from "../src/llm/anthropic.js";
import { gradeAnswer, makeQuiz, nameConv, nameThemes, relate, sortThemes, type Task } from "../src/llm/tasks.js";
import type { LlmProvider } from "../src/llm/types.js";
import { SAMPLE } from "./make-sample.js";

const mock = process.argv.includes("--mock");
// 材料が日本語なので、AI への指示も日本語のものを使う（--en を付けると、英語の指示で試す）
setDefaultLang(process.argv.includes("--en") ? "en" : "ja");

/** 100 万トークンあたりの料金（ドル）。2026 年 12 月の Anthropic の資料の値 */
const PRICE: Record<string, { input: number; output: number }> = {
  "claude-haiku-5-5": { input: 0.1, output: 0.5 },
  "claude-sonnet-5-5": { input: 2, output: 10 },
  "claude-opus-5-5": { input: 4, output: 20 },
};
const usd = (model: string, u: { input: number; output: number }) => {
  const p = PRICE[model];
  return p ? (u.input * p.input + u.output * p.output) / 1e6 : NaN;
};

/* ───── 呼び出しごとのトークン数を控える ───── */
const inner = new AnthropicProvider();
let last: { model: string; input: number; output: number; ms: number } | null = null;
const recording: LlmProvider = {
  name: "recording",
  async generateJson(req) {
    const t0 = Date.now();
    const res = await inner.generateJson(req);
    last = { model: req.model, input: res.usage?.input ?? 0, output: res.usage?.output ?? 0, ms: Date.now() - t0 };
    return res;
  },
};
const llm = createLlm(mock ? "mock" : "live", recording);

interface Row {
  task: string;
  label: string;
  model: string;
  input: number;
  output: number;
  usd: number;
  ms: number;
  out?: unknown;
  error?: string;
  note?: string;
}
const rows: Row[] = [];

async function run<I, O>(task: Task<I, O>, label: string, input: I, look?: (out: O) => string): Promise<O | null> {
  last = null;
  process.stdout.write(`${task.id}｜${label} … `);
  try {
    const out = await llm.run(task, input);
    const u = last ?? { model: llm.modelFor(task as never), input: 0, output: 0, ms: 0 };
    const row: Row = { task: task.id, label, model: u.model, input: u.input, output: u.output, usd: usd(u.model, u), ms: u.ms, out, note: look?.(out) };
    rows.push(row);
    console.log(mock ? "ok（mock）" : `ok  入力 ${u.input}・出力 ${u.output} トークン  $${row.usd.toFixed(5)}  ${(u.ms / 1000).toFixed(1)} 秒`);
    return out;
  } catch (err) {
    const u = last ?? { model: llm.modelFor(task as never), input: 0, output: 0, ms: 0 };
    rows.push({ task: task.id, label, model: u.model, input: u.input, output: u.output, usd: usd(u.model, u), ms: u.ms, error: String((err as Error).message ?? err) });
    console.log(`失敗：${(err as Error).message}`);
    // 最初の 1 回で失敗したら（キーがないなど）、残りも同じなので止める
    if (rows.length === 1) {
      console.error("\n最初の呼び出しで失敗したので止めます。.env の ANTHROPIC_API_KEY（または ant auth login）を確かめてください。");
      process.exit(1);
    }
    return null;
  }
}

/* ───── 材料 ───── */
const day = today();
const parsed = parseFile("conversations.json", readFileSync(path.join(ROOT, "public", "samples", "chatgpt-export.json")), day);
const conv = (title: string): RawConv => {
  const c = parsed.convs.find((x) => x.title === title);
  if (!c) throw new Error(`試し用の聞いたことに「${title}」がありません`);
  return c;
};
const forAi = (c: RawConv) => convForAi(c.turns, c.ai, true).text;
const asks = (c: RawConv) => c.turns.filter((t) => t.role === "user" && !t.hide).slice(0, 3).map((t) => maskPii(t.text).text.replace(/\s+/g, " "));
const aiText = (c: RawConv) => c.turns.filter((t) => t.role === "ai" && !t.hide).map((t) => maskPii(t.text).text).join("\n");

// npm run demo と同じ作り話のノート（id は 1 から）
const NOTES = [
  { id: 1, theme: "日経株価", title: "円高と株価のきほん", day: "2026-11-05", text: "円高になると、日本の株は下がる。輸出企業の利益が減るから。円高でも上がる株はある？" },
  { id: 2, theme: "日経株価", title: "為替と株価の動き", day: "2026-11-21", text: "為替と日経平均の動きを見比べる。為替と株価の動きには、あまり関係がないように見えた。為替が動いた日でも、株価が動かない日があった。関係が見えないのは、見ている期間が短いから？" },
  { id: 3, theme: "仕事", title: "会議メモ", day: "2026-11-13", text: "会議の前に問いを1つ決めておくと、話がずれにくい。問いを決めた会議は、時間内に結論が出た。" },
  { id: 4, theme: "運動", title: "ランニングの距離", day: "2026-11-16", text: "週に3回、5kmずつ走るのが続けやすい。距離を伸ばすなら、何週間ごとに増やす？" },
  { id: 5, theme: "家事", title: "献立の決め方", day: "2026-11-18", text: "週末に1週間分の献立を決めると、平日が楽になる。平日の夕方に考える時間が一番しんどいから。" },
  { id: 6, theme: "日経株価", title: "決算の週のメモ", day: "2026-12-05", text: "決算発表が続いた週。個別株の動きが指数より大きく感じた。決算の週は、指数より個別株を見たほうがいい？どの決算を見ればいいかまでは調べられなかった。" },
  { id: 7, theme: "運動", title: "膝の違和感", day: "2026-12-07", text: "走った翌日に膝が張る。距離より速さの問題かもしれない。ゆっくり走った日は、翌日に張りが出なかった。走る前と後、どちらのストレッチが効く？" },
];
const THEMES = ["日経株価", "仕事", "運動", "家事"];
const SAMPLE_THEME: Record<string, string> = Object.fromEntries(SAMPLE.map((s) => [s.title, s.theme]));
// 今あるテーマ（名前と、入っている聞いたことの題を少し）
const HINTS = THEMES.map((name) => ({ name, examples: parsed.convs.filter((c) => c.title && SAMPLE_THEME[c.title] === name).slice(0, 3).map((c) => c.title!) }));
const notesOf = (...ids: number[]) => NOTES.filter((n) => ids.includes(n.id)).map(({ id, title, text }) => ({ id, title, text }));
const ns = (s: string) => s.replace(/\s+/g, "");

console.log(mock ? "mock で流れだけ確かめます（API は呼びません）\n" : `本物の AI で動かします（ふだん：${config.model}、テスト：${config.explainModel}）\n`);

/* ───── 1. 聞いたことの題と要約（取り込み 1 件に 1 回） ───── */
const NAME_CASES: [string, number[]][] = [
  ["円高なのに株価が上がった日", [1, 2, 6]],
  ["議題の決め方", [3]],
  ["心拍数ゾーン", [4, 7]],
  ["作り置きの日持ち", [5]],
];
for (const [title, nids] of NAME_CASES) {
  await run(nameConv, title, { text: forAi(conv(title)), themes: HINTS, notes: notesOf(...nids) }, (o) => `題「${o.title}」／テーマ「${o.theme}」／手がかり ${o.clues.map((c) => `${c.note}:${c.kind}`).join("・") || "なし"}`);
}
// どのテーマにも入らない聞いたこと（新しいテーマ名を付けるか）
const offTopic = parsePaste(
  "あなた：Python でリストを大きい順に並べ替えるには？\nChatGPT：sorted(リスト, reverse=True) を使うと、大きい順に並べた新しいリストが返ります。元のリストを並べ替えたいときは、リスト.sort(reverse=True) を使います。\nあなた：辞書の値で並べ替えるときは？\nChatGPT：sorted(辞書.items(), key=lambda kv: kv[1], reverse=True) のように、key に値を取り出す関数を渡します。",
  day,
);
await run(nameConv, "どのテーマにも入らない話（Python）", { text: forAi(offTopic), themes: HINTS, notes: notesOf(1, 3) }, (o) => `題「${o.title}」／テーマ「${o.theme}」／手がかり ${o.clues.length}件`);
// 長い会話（AI に渡す本文の上限 7000 字まで詰めたとき。料金の上限を見る）
const long: RawConv = { ...conv("円高と株価のきほん"), turns: parsed.convs.flatMap((c) => c.turns) };
for (let k = 0; forAi(long).length < 7000 && k < 20; k++) long.turns = [...long.turns, ...long.turns];
await run(nameConv, `上限の長さ（${Math.min(forAi(long).length, 7000)}字・料金を見る）`, { text: forAi(long), themes: HINTS, notes: notesOf(1, 2, 3, 4, 5) }, (o) => `題「${o.title}」／テーマ「${o.theme}」`);

/* ───── 2. テーマ名（はじめての取り込みで 1 回） ───── */
const groups = THEMES.map((t) => parsed.convs.filter((c) => c.title && SAMPLE_THEME[c.title] === t).slice(0, 6).map((c) => c.title!));
await run(nameThemes, "4つのまとまり", { groups }, (o) => `${o.names.join("・")}（元は ${THEMES.join("・")}）`);

/* ───── 2b. テーマ分け（まとめて追加するとき・グループのカテゴリ。題だけを渡す） ───── */
const titled = parsed.convs.filter((c) => c.title && SAMPLE_THEME[c.title]);
await run(sortThemes, `${titled.length} 件を分ける（テーマはまだない）`, { themes: [], items: titled.map((c, k) => ({ n: k + 1, text: c.title! })), single: false }, (o) =>
  o.groups.map((g) => `${g.theme}（${g.items.map((n) => SAMPLE_THEME[titled[n - 1]?.title ?? ""] ?? "?").join("・")}）`).join(" ／ "),
);
await run(sortThemes, "1 件を、今あるテーマへ", { themes: HINTS, items: [{ n: 1, text: "インターバル走のやり方" }], single: true }, (o) => o.groups.map((g) => `${g.theme}:${g.items.join(",")}`).join(" ／ "));

/* ───── 3. つながり（ノートを保存したとき・地図の分析） ───── */
const target = NOTES[1]!;
const relItems = [
  ...NOTES.filter((n) => n.id !== target.id).map((n, i) => ({ id: i, label: n.title, text: n.text })),
  { id: 6, label: "円高なのに株価が上がった日", text: asks(conv("円高なのに株価が上がった日")).join(" ") + " " + aiText(conv("円高なのに株価が上がった日")) },
  { id: 7, label: "金利差と為替", text: asks(conv("金利差と為替")).join(" ") + " " + aiText(conv("金利差と為替")) },
];
await run(relate, `基準「${target.title}」と候補 ${relItems.length}`, { target: { label: target.title, text: target.text }, items: relItems }, (o) =>
  o.rels.filter((r) => r.kind !== "なし").map((r) => `${relItems.find((x) => x.id === r.id)?.label}:${r.kind}`).join("・") || "すべて なし",
);

/* ───── 4. テストの問い ───── */
const stockTitles = parsed.convs.filter((c) => c.title && SAMPLE_THEME[c.title] === "日経株価").map((c) => c.title!);
// 同じことの聞き直し（円高と株価）は 1 つにまとめ、3 回聞いたことにする（アプリと同じ）
const reAsked = ["円高と株価のきほん", "為替と日経平均"];
const quizConvs = stockTitles
  .filter((t) => !reAsked.includes(t))
  .map((t, i) => ({ id: 101 + i, title: t, asks: asks(conv(t)), times: t === "円高と日経平均の関係" ? 3 : 1, noted: ["円高と日経平均の関係", "決算シーズンの見方"].includes(t) }));
const quiz = await run(
  makeQuiz,
  `テーマ「日経株価」（聞いたこと ${quizConvs.length}）`,
  { theme: "日経株価", convs: quizConvs.map(({ title: _t, ...c }) => c), notes: NOTES.filter((n) => n.theme === "日経株価").map((n) => ({ title: n.title, text: n.text })) },
  (o) => o.items.map((q) => `「${q.question}」← ${q.convs.map((id) => quizConvs.find((c) => c.id === id)?.title ?? `?${id}`).join("・")}`).join(" ／ "),
);

/* ───── 5. 採点（決まった問いに、よい答え・まちがいを含む答え・「分からない」の 3 つ） ───── */
const gq = "円高になると日本の株価が下がりやすいのはなぜ？ それでも上がる日があるのはなぜ？";
const gsrc = [
  { id: 201, text: aiText(conv("円高と株価のきほん")) },
  { id: 202, text: aiText(conv("円高なのに株価が上がった日")) },
];
const gnotes = NOTES.filter((n) => n.theme === "日経株価").map((n) => ({ id: n.id, day: n.day, text: n.text }));
const ANSWERS: [string, string][] = [
  ["よい答え", "輸出企業は海外で稼いだお金を円に直すので、円高だと利益が減り、株が売られやすい。ただ、株価は為替だけで決まらないので、ほかの材料（たとえば米国株の上昇や良い決算）が強ければ、円高でも上がる日がある。"],
  ["まちがいを含む答え", "円高になると輸入品が高くなって、会社のコストが増えるから株が下がる。だから円高の日は必ず株価が下がる。"],
  ["分からない", ""],
];
for (const [label, answer] of ANSWERS) {
  await run(gradeAnswer, label, { question: gq, answer, sources: gsrc, notes: gnotes }, (o) => {
    const quotes = [...o.missing, ...o.wrong];
    const real = quotes.filter((q) => ns(gsrc.find((s) => s.id === q.src)?.text ?? "").includes(ns(q.quote))).length;
    const beforeReal = o.before ? ns(gnotes.find((n) => n.id === o.before!.note)?.text ?? "").includes(ns(o.before.quote)) : null;
    return [
      `判定 ${o.verdict}`,
      `言えている：${o.said.join("・") || "なし"}`,
      `足りない：${o.missing.map((m) => m.point).join("・") || "なし"}`,
      `違う：${o.wrong.map((m) => m.point).join("・") || "なし"}`,
      `前のノート：${o.before ? `${o.before.point}（引用${beforeReal ? "あり" : "が見つからない"}）` : "なし"}`,
      `引用 ${real}/${quotes.length} が資料に本当にある`,
    ].join("／");
  });
}
// 問いを作れていれば、その 1 問目にも「分からない」で答える（問いと根拠の組み合わせが使えるか）
if (quiz?.items[0]) {
  const q = quiz.items[0];
  const srcs = q.convs.map((id) => quizConvs.find((c) => c.id === id)).filter((c) => !!c).map((c) => ({ id: c!.id, text: aiText(conv(c!.title)) }));
  if (srcs.length) await run(gradeAnswer, `作った問い 1 に「分からない」`, { question: q.question, answer: "", sources: srcs, notes: gnotes }, (o) => `判定 ${o.verdict}／足りない：${o.missing.map((m) => m.point).join("・")}`);
}
// 長い根拠（会話 2 つ × 6000 字の上限まで詰めたとき。料金を見る）
const pad = (s: string) => {
  let t = s;
  while (t.length < 6000) t += "\n" + s;
  return t.slice(0, 6000) + "\n（以下略）";
};
const allAi = parsed.convs.map(aiText).join("\n");
await run(gradeAnswer, "上限の長さ（根拠 6000 字 × 2・料金を見る）", { question: gq, answer: ANSWERS[0]![1], sources: gsrc.map((s) => ({ id: s.id, text: pad(s.text + "\n" + allAi) })), notes: gnotes }, (o) => `判定 ${o.verdict}`);

/* ───── まとめ ───── */
const LABEL: Record<string, string> = { "name-conv": "題と要約", "name-themes": "テーマ名", "sort-themes": "テーマ分け", relate: "つながり", "make-quiz": "テストの問い", "grade-answer": "採点" };
const ok = rows.filter((r) => !r.error);
const lines: string[] = [`# Wakeline の AI を本物で動かした結果（${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC）`, ""];
lines.push(`ふだん：${config.model}／テスト：${config.explainModel}${mock ? "（mock）" : ""}`, "");
lines.push("| 仕事 | 場面 | 入力 | 出力 | 料金（ドル） | 秒 | 答え |", "|---|---|---:|---:|---:|---:|---|");
for (const r of rows) lines.push(`| ${LABEL[r.task] ?? r.task} | ${r.label} | ${r.input} | ${r.output} | ${Number.isNaN(r.usd) ? "—" : r.usd.toFixed(5)} | ${(r.ms / 1000).toFixed(1)} | ${r.error ? `失敗：${r.error}` : (r.note ?? "").replace(/\|/g, "｜")} |`);
lines.push("", "## 仕事ごとの 1 回あたり（上限の長さの回は除く）", "", "| 仕事 | 回数 | 入力（平均） | 出力（平均） | 1 回の料金（平均） |", "|---|---:|---:|---:|---:|");
for (const id of Object.keys(LABEL)) {
  const rs = ok.filter((r) => r.task === id && !r.label.startsWith("上限"));
  if (!rs.length) continue;
  const avg = (f: (r: Row) => number) => rs.reduce((a, r) => a + f(r), 0) / rs.length;
  lines.push(`| ${LABEL[id]} | ${rs.length} | ${Math.round(avg((r) => r.input))} | ${Math.round(avg((r) => r.output))} | ${mock ? "—" : `$${avg((r) => r.usd).toFixed(5)}`} |`);
}
const total = ok.reduce((a, r) => a + (Number.isNaN(r.usd) ? 0 : r.usd), 0);
lines.push("", `全部で ${rows.length} 回（失敗 ${rows.length - ok.length}）、$${total.toFixed(4)}。`);
const dir = path.join(ROOT, "data", "try-ai");
mkdirSync(dir, { recursive: true });
const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
writeFileSync(path.join(dir, `${stamp}.md`), lines.join("\n") + "\n");
writeFileSync(path.join(dir, `${stamp}.json`), JSON.stringify(rows, null, 2));
console.log("\n" + lines.join("\n"));
console.log(`\n書いたファイル：data/try-ai/${stamp}.md・.json`);
if (rows.some((r) => r.error)) process.exitCode = 1;
