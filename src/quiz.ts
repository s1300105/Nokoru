import { nowIso } from "./config.js";
import type { Ctx } from "./convs/importer.js";
import { maskPii } from "./convs/pii.js";
import { OTHER, readTurns, ref } from "./convs/store.js";
import { repeatGroups } from "./analysis/repeats.js";
import { gradeAnswer, makeQuiz, versionOf } from "./llm/tasks.js";
import { logReaction } from "./log.js";
import { UserError } from "./map.js";
import { createNote, noteFullText, type PartIn } from "./notes.js";
import { t } from "./i18n.js";

/**
 * テスト：テーマごとに、本当に理解しているかを確かめる。
 *   ① そのテーマで聞いたこと（何度も聞いた・ノートにしていないものを先に）から、問いを 3 つ作る（AI）
 *   ② 本人が自分の言葉で答える
 *   ③ 本人が受け取った AI の返答と本人のノートだけを根拠に確かめる（AI）。根拠の文は、本当にあるかを確かめてから出す
 *   ④ 「ノートにする」で、問い・自分の答え・足りないところの文を置いた下書きを開く
 */

type Verdict = "ok" | "part" | "no";
interface ConvRef {
  id: number;
  title: string;
  day: string;
  ai: string;
}
interface Point {
  point: string;
  quote: string;
  conv: ConvRef;
}
export interface QuizResult {
  said: string[];
  missing: Point[];
  wrong: Point[];
  before: { note: { id: number; title: string; day: string }; quote: string; point: string } | null;
}

const norm = (t: string) => t.replace(/[\s「」『』"“”]/g, "");

/** テストに使う聞いたこと（地図にあるもの。Wakeline が作った説明は除く） */
async function themeConvs(ctx: Ctx, themeId: number) {
  return (await ctx.db
    .prepare(
      "SELECT id, title, day, ai FROM convs WHERE theme_id = ? AND hidden = 0 AND merged_into IS NULL AND source != 'wakeline' ORDER BY day DESC, id DESC",
    )
    .all(themeId)) as ConvRef[];
}

/** AI に見せるノートの数の上限（1回の呼び出しの大きさを決まった範囲に収める。多いときは新しいものから） */
const MAX_NOTES = 40;

/** そのテーマのノート（新しいものから MAX_NOTES 件を、古い順に） */
async function themeNotes(ctx: Ctx, themeId: number) {
  const rows = (await ctx.db
    .prepare("SELECT id, title, day FROM notes WHERE theme_id = ? AND status = 'saved' AND template != 'bp' ORDER BY day DESC, id DESC LIMIT ?")
    .all(themeId, MAX_NOTES)) as { id: number; title: string; day: string }[];
  return rows.reverse();
}

/** 聞いたことごとに、ほぼ同じことを聞いた日（別々の会話で聞き直していれば、その日も入る） */
async function askedDays(ctx: Ctx): Promise<Map<number, string[]>> {
  const out = new Map<number, string[]>();
  for (const g of await repeatGroups(ctx.db)) {
    const days = [...new Set(g.items.map((i) => i.day))].sort();
    for (const c of g.convIds) out.set(c, [...new Set([...(out.get(c) ?? []), ...days])].sort());
  }
  return out;
}

/** 聞き直しのまとまり：同じまとまりの聞いたことは、出題では 1 つとして扱う（新しいものを代表に） */
async function sameAsk(ctx: Ctx): Promise<Map<number, number>> {
  const out = new Map<number, number>();
  (await repeatGroups(ctx.db)).forEach((g, i) => g.convIds.forEach((c) => out.set(c, out.get(c) ?? i)));
  return out;
}

async function summary(ctx: Ctx, quizId: number) {
  const rows = (await ctx.db.prepare("SELECT verdict FROM quiz_items WHERE quiz_id = ? AND answer IS NOT NULL").all(quizId)) as { verdict: Verdict }[];
  const total = ((await ctx.db.prepare("SELECT COUNT(*) n FROM quiz_items WHERE quiz_id = ?").get(quizId)) as { n: number }).n;
  return {
    ok: rows.filter((r) => r.verdict === "ok").length,
    part: rows.filter((r) => r.verdict === "part").length,
    no: rows.filter((r) => r.verdict === "no").length,
    done: rows.length,
    total,
  };
}

/** テーマの一覧と、それぞれの前回の結果 */
export async function listQuiz(ctx: Ctx) {
  const themes = (await ctx.db.prepare("SELECT id, name FROM themes ORDER BY id").all()) as { id: number; name: string }[];
  return {
    themes: (
      await Promise.all(
        themes.map(async (t) => {
        const convs = (await themeConvs(ctx, t.id)).length;
        const last = (await ctx.db
          .prepare(
            "SELECT q.id, q.day FROM quizzes q WHERE q.theme_id = ? AND EXISTS (SELECT 1 FROM quiz_items i WHERE i.quiz_id = q.id AND i.answer IS NOT NULL) ORDER BY q.id DESC LIMIT 1",
          )
          .get(t.id)) as { id: number; day: string } | undefined;
        return { id: t.id, name: t.name, convs, last: last ? { id: last.id, day: last.day, ...(await summary(ctx, last.id)) } : null };
        }),
      )
    )
      .filter((t) => t.convs > 0)
      // 「その他」はいろいろな話題が入るので、最後に
      .sort((a, b) => Number(a.name === OTHER) - Number(b.name === OTHER)),
  };
}

/** 1つの聞いたことから問いを作る（はじめの1件）。そのテーマのテストとして残る */
export async function startConvQuiz(ctx: Ctx, convId: number): Promise<{ id: number }> {
  const c = (await ctx.db.prepare("SELECT theme_id FROM convs WHERE id = ? AND merged_into IS NULL").get(convId)) as { theme_id: number | null } | undefined;
  if (!c) throw new UserError(t("聞いたことが見つかりません。"));
  if (!c.theme_id) throw new UserError(t("この聞いたことは、まだテーマに入っていません。"));
  return startQuiz(ctx, c.theme_id, convId);
}

/** テーマから問いを作る（only を渡すと、その聞いたことだけから） */
export async function startQuiz(ctx: Ctx, themeId: number, only?: number): Promise<{ id: number }> {
  const { db, llm } = ctx;
  const theme = (await db.prepare("SELECT name FROM themes WHERE id = ?").get(themeId)) as { name: string } | undefined;
  if (!theme) throw new UserError(t("テーマが見つかりません。"));
  const convs = (await themeConvs(ctx, themeId)).filter((c) => only === undefined || c.id === only);
  if (!convs.length) throw new UserError(t("このテーマには、まだ聞いたことがありません。"));
  const days = await askedDays(ctx);
  const group = await sameAsk(ctx);
  const noted = new Set(((await db.prepare("SELECT DISTINCT conv_id FROM note_convs").all()) as { conv_id: number }[]).map((r) => r.conv_id));
  const seen = new Set<number>();
  const uniq = convs.filter((c) => {
    const g = group.get(c.id);
    if (g === undefined) return true;
    if (seen.has(g)) return false;
    seen.add(g);
    return true;
  });
  const withAsks = [];
  for (const c of uniq)
    withAsks.push({
      id: c.id,
      times: Math.max(1, days.get(c.id)?.length ?? 1),
      noted: noted.has(c.id),
      asks: (await readTurns(db, c.id))
        .filter((t) => t.role === "user" && !t.hide)
        .slice(0, 3)
        .map((t) => maskPii(t.text).text.replace(/\s+/g, " ")),
    });
  const cands = withAsks
    .filter((c) => c.asks.length)
    .sort((a, b) => b.times - a.times || Number(a.noted) - Number(b.noted))
    .slice(0, 15);
  if (!cands.length) throw new UserError(t("このテーマには、まだ聞いたことがありません。"));
  const notes = [];
  for (const n of await themeNotes(ctx, themeId)) notes.push({ title: n.title, text: await noteFullText(db, n.id) });
  // 「その他」は、AI にも使う人の言語の言い方で伝える
  const { items } = await llm.run(makeQuiz, { theme: theme.name === OTHER ? t(OTHER) : theme.name, convs: cands, notes });
  const ok = new Set(cands.map((c) => c.id));
  const qs = items.map((q) => ({ ...q, convs: q.convs.filter((c) => ok.has(c)) })).filter((q) => q.convs.length);
  if (!qs.length) throw new UserError(t("問いを作れませんでした。もう一度お試しください。"));
  const id = await db.tx(async () => {
    const qid = Number((await db.prepare("INSERT INTO quizzes(theme_id, day, created_at) VALUES (?, ?, ?)").run(themeId, ctx.today, nowIso())).lastInsertRowid);
    for (const [i, q] of qs.entries())
      await db.prepare("INSERT INTO quiz_items(quiz_id, idx, question, convs) VALUES (?, ?, ?, ?)").run(qid, i, q.question, JSON.stringify(q.convs));
    return qid;
  });
  await logReaction(db, { stype: "quiz", target: `t${themeId}`, reaction: "made", method: "llm", model: llm.modelFor(makeQuiz as never), promptVersion: versionOf(makeQuiz) });
  return { id };
}

interface ItemRow {
  id: number;
  quiz_id: number;
  idx: number;
  question: string;
  convs: string;
  answer: string | null;
  verdict: string;
  result: string;
  note_id: number | null;
}

async function itemOut(ctx: Ctx, r: ItemRow, days: Map<number, string[]>) {
  const ids = JSON.parse(r.convs) as number[];
  const conv = ctx.db.prepare("SELECT day FROM convs WHERE id = ?");
  const all: string[] = [];
  for (const c of ids) all.push(...(days.get(c) ?? [((await conv.get(c)) as { day: string } | undefined)?.day ?? ""]));
  const asked = [...new Set(all.filter(Boolean))].sort();
  const note = r.note_id ? ((await ctx.db.prepare("SELECT id FROM notes WHERE id = ?").get(r.note_id)) as { id: number } | undefined) : undefined;
  return {
    id: r.id,
    question: r.question,
    asked,
    answer: r.answer,
    verdict: (r.verdict || null) as Verdict | null,
    result: r.result ? (JSON.parse(r.result) as QuizResult) : null,
    note: note?.id ?? null,
  };
}

export async function getQuiz(ctx: Ctx, id: number) {
  const { db } = ctx;
  const q = (await db.prepare("SELECT q.id, q.day, q.theme_id, t.name FROM quizzes q JOIN themes t ON t.id = q.theme_id WHERE q.id = ?").get(id)) as
    | { id: number; day: string; theme_id: number; name: string }
    | undefined;
  if (!q) throw new UserError(t("テストが見つかりません。"));
  const days = await askedDays(ctx);
  const items = [];
  for (const r of (await db.prepare("SELECT * FROM quiz_items WHERE quiz_id = ? ORDER BY idx").all(id)) as ItemRow[]) items.push(await itemOut(ctx, r, days));
  const prev = (await db
    .prepare(
      "SELECT q.id, q.day FROM quizzes q WHERE q.theme_id = ? AND q.id < ? AND EXISTS (SELECT 1 FROM quiz_items i WHERE i.quiz_id = q.id AND i.answer IS NOT NULL) ORDER BY q.id DESC LIMIT 1",
    )
    .get(q.theme_id, id)) as { id: number; day: string } | undefined;
  return {
    id: q.id,
    day: q.day,
    theme: { id: q.theme_id, name: q.name },
    items,
    score: await summary(ctx, id),
    prev: prev ? { day: prev.day, ...(await summary(ctx, prev.id)) } : null,
  };
}

async function itemRow(ctx: Ctx, itemId: number): Promise<ItemRow> {
  const r = (await ctx.db.prepare("SELECT * FROM quiz_items WHERE id = ?").get(itemId)) as ItemRow | undefined;
  if (!r) throw new UserError(t("問いが見つかりません。"));
  return r;
}

/** 本人の答えを確かめる（空の答えは「分からない」） */
export async function answerItem(ctx: Ctx, itemId: number, answer: string) {
  const { db, llm } = ctx;
  const r = await itemRow(ctx, itemId);
  const text = answer.trim().slice(0, 2000);
  const convIds = JSON.parse(r.convs) as number[];
  const convs: ConvRef[] = [];
  for (const id of convIds) {
    const c = (await db.prepare("SELECT id, title, day, ai FROM convs WHERE id = ?").get(id)) as ConvRef | undefined;
    if (c) convs.push(c);
  }
  // 根拠：受け取った AI の返答（会話ごと）
  const sources: { id: number; text: string }[] = [];
  for (const c of convs) {
    let body = (await readTurns(db, c.id))
      .filter((t) => t.role === "ai" && !t.hide)
      .map((t) => maskPii(t.text).text)
      .join("\n");
    if (body.length > 6000) body = body.slice(0, 6000) + "\n" + t("（以下略）");
    sources.push({ id: c.id, text: body });
  }
  const theme = ((await db.prepare("SELECT theme_id FROM quizzes WHERE id = ?").get(r.quiz_id)) as { theme_id: number }).theme_id;
  const noteRows = await themeNotes(ctx, theme);
  const notes = [];
  for (const n of noteRows) notes.push({ id: n.id, day: n.day, text: await noteFullText(db, n.id) });
  const out = await llm.run(gradeAnswer, { question: r.question, answer: text, sources, notes });
  // 根拠の文が本当にあるものだけを残す
  const srcText = new Map(sources.map((s) => [s.id, norm(s.text)]));
  const byId = new Map(convs.map((c) => [c.id, c]));
  const real = (xs: { point: string; src: number; quote: string }[]): Point[] =>
    xs.filter((x) => byId.has(x.src) && x.quote && srcText.get(x.src)!.includes(norm(x.quote))).map((x) => ({ point: x.point, quote: x.quote.slice(0, 300), conv: byId.get(x.src)! }));
  const bn = out.before ? noteRows.find((n) => n.id === out.before!.note) : undefined;
  const before =
    out.before && bn && norm(notes.find((n) => n.id === bn.id)!.text).includes(norm(out.before.quote))
      ? { note: { id: bn.id, title: bn.title, day: bn.day }, quote: out.before.quote.slice(0, 160), point: out.before.point }
      : null;
  const result: QuizResult = { said: text ? out.said : [], missing: real(out.missing), wrong: real(out.wrong), before };
  const verdict: Verdict = text ? out.verdict : "no";
  await db.prepare("UPDATE quiz_items SET answer = ?, verdict = ?, result = ? WHERE id = ?").run(text, verdict, JSON.stringify(result), itemId);
  await logReaction(db, {
    stype: "quiz-grade",
    target: `q${itemId}`,
    reaction: verdict,
    method: "llm",
    model: llm.modelFor(gradeAnswer as never),
    promptVersion: versionOf(gradeAnswer),
    userText: text,
  });
  return await itemOut(ctx, await itemRow(ctx, itemId), await askedDays(ctx));
}

/** 「ノートにする」：問い・自分の答え（まとめ）・足りないところの文（聞いたことから）を置いた下書きを開く */
export async function noteFromItem(ctx: Ctx, itemId: number): Promise<{ id: number }> {
  const { db } = ctx;
  const r = await itemRow(ctx, itemId);
  if (r.note_id && (await db.prepare("SELECT id FROM notes WHERE id = ?").get(r.note_id))) return { id: r.note_id };
  const res = r.result ? (JSON.parse(r.result) as QuizResult) : null;
  const pts = [...(res?.missing ?? []), ...(res?.wrong ?? [])];
  const parts: PartIn[] = [
    { key: "q", kind: "q", label: "", text: r.question, x: 40, y: 140, w: 340, fromConv: null },
    { key: "s", kind: "sum", label: "", text: r.answer ?? "", x: 40, y: 330, w: 340, fromConv: null },
    ...pts.map((p, i): PartIn => ({ key: `c${i}`, kind: "none", label: t("聞いたことから"), text: p.quote, x: 420, y: 140 + i * 170, w: 340, fromConv: p.conv.id })),
  ];
  const side = pts[0]?.conv.id ?? (JSON.parse(r.convs) as number[])[0] ?? null;
  const id = await createNote(db, ctx.today, { title: r.question, sideConv: side, parts, links: [] });
  await db.prepare("UPDATE quiz_items SET note_id = ? WHERE id = ?").run(id, itemId);
  await logReaction(db, { stype: "quiz-note", target: ref("n", id), reaction: "made", method: "user" });
  return { id };
}
