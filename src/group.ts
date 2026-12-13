import { AsyncLocalStorage } from "node:async_hooks";
import { addDays, nowIso } from "./config.js";
import { maskPii } from "./convs/pii.js";
import { sortByAi } from "./convs/sort.js";
import { readTurns } from "./convs/store.js";
import type { DB } from "./db.js";
import { dot, embedder, fromBlob, toBlob } from "./embed.js";
import type { Llm } from "./llm/index.js";
import { logReaction } from "./log.js";
import { packCircles, spread, UserError } from "./map.js";
import { createNote, deleteNote, getNote, kindName, kindNameNow } from "./notes.js";
import { t, tc } from "./i18n.js";

/**
 * グループ（プロジェクト）：メンバーが、自分の聞いたこと・ノートから選んだものだけを「出す」。
 * 出したものは、出した人の個人のデータとは別の、プロジェクトのデータに写しを置く（個人情報は伏せてから）。
 * プロジェクトごとにデータ（地図）を分ける。プロジェクトの一覧は別のデータに置く。
 *   - 共有の棚：出されたもの。カテゴリ（地図の円と同じまとまり）ごとに、新しい順。「私がまとめる」
 *   - カテゴリ：出したときに AI が決める（AI を使えないときは、埋め込みで近いものどうしをまとめる）
 *   - もう誰かが聞いています：出したとき、ほかの人が出した近いものを知らせる（埋め込みの近さだけ）
 *   - 補足・反対・質問：出されたものに、自分のノートをつなぐ
 * ログインして使う（src/auth.ts）。試しのデータ（npm run demo）では、メンバー（A・B・C さん）を画面で切り替える。
 */

/** プロジェクトのデータ・全体のデータも、個人のデータと同じ DB で扱う（スキーマが違うだけ） */
export type GDB = DB;

/** ログインせずに使うときのメンバー（試しのデータ・試験用） */
export const MEMBERS = [
  { id: "a", name: "A" },
  { id: "b", name: "B" },
  { id: "c", name: "C" },
] as const;
export const isMember = (v: unknown): v is string => MEMBERS.some((m) => m.id === v);
/** ログインして使うとき：メンバーの名前の引き方（サーバーがリクエストごとに渡す） */
export const names = new AsyncLocalStorage<(id: string) => string | undefined>();
const nameOf = (id: string | null | undefined) => (id ? names.getStore()?.(id) : undefined) ?? demoName(id);
/** ログインせずに使うときの呼び名（A さん など） */
const demoName = (id: string | null | undefined) => {
  const m = MEMBERS.find((x) => x.id === id);
  return m ? t("{0}さん", m.name) : "";
};

export async function listProjects(p: GDB) {
  return (await p.prepare("SELECT id, name FROM projects ORDER BY id").all()) as { id: number; name: string }[];
}

export async function createProject(p: GDB, name: unknown): Promise<{ id: number }> {
  const n = String(name ?? "").replace(/\s+/g, " ").trim();
  if (!n) throw new UserError(t("名前を入れてください。"));
  if (n.length > 40) throw new UserError(t("名前は40文字までにしてください。"));
  return { id: Number((await p.prepare("INSERT INTO projects(name, created_at) VALUES (?, ?)").run(n, nowIso())).lastInsertRowid) };
}

/** プロジェクトが1つもなければ、1つ作る */
export async function ensureProject(p: GDB, name = t("最初のプロジェクト")) {
  if (!(await listProjects(p)).length) await createProject(p, name);
}

/** チームのために書いたノートの印（"p番号/item:番号" か "p番号/gap:…"）から、プロジェクトの番号。古い印はプロジェクト 1 */
export const projectOfTeamFor = (teamFor: string) => Number(/^p(\d+)\//.exec(teamFor)?.[1] ?? 1);
const refOfTeamFor = (teamFor: string) => teamFor.replace(/^p\d+\//, "");

export interface GCtx {
  /** 今のプロジェクトのデータ */
  g: GDB;
  /** 今のプロジェクトの番号 */
  pid: number;
  /** 今使っているメンバー */
  me: string;
  llm: Llm;
  today: string;
  /** メンバーの個人のデータ */
  personal: (member: string) => DB;
}

interface ItemRow {
  id: number;
  kind: "conv" | "note";
  by: string;
  src: number;
  title: string;
  body: string;
  text: string;
  memo: string;
  unsure: number;
  day: string;
  emb: Buffer | null;
  taker: string | null;
  answer: number | null;
  for_ref: string;
  taken_day: string;
  /** カテゴリの名前（AI が決めたもの。まだなら空） */
  cat: string;
}
export interface ConvBody {
  ai: string;
  turns: { role: "user" | "ai"; text: string }[];
}
export interface NoteBody {
  parts: {
    key: string;
    kind: string;
    name: string;
    text: string;
  }[];
  links: [string, string, string][];
}

const norm = (t: string) => t.replace(/[\s「」『』"“”]/g, "");
const item = async (g: GDB, id: number) => (await g.prepare("SELECT * FROM items WHERE id = ?").get(id)) as ItemRow | undefined;
const SKIP = new Set(["frame", "oval", "tl"]);

/* ───────── 出す ───────── */

/** 出す前に本人が確かめる中身（個人情報を伏せたあと）と、伏せた数 */
async function snapshot(db: DB, kind: "conv" | "note", id: number) {
  if (kind === "conv") {
    const c = (await db.prepare("SELECT id, title, ai FROM convs WHERE id = ? AND merged_into IS NULL").get(id)) as { id: number; title: string; ai: string } | undefined;
    if (!c) throw new UserError(t("聞いたことが見つかりません。"));
    let masked = 0;
    const turns = (await readTurns(db, id))
      .filter((t) => !t.hide)
      .map((t) => {
        const m = maskPii(t.text);
        masked += m.count;
        return { role: t.role, text: m.text };
      });
    const title = maskPii(c.title);
    const body: ConvBody = { ai: c.ai, turns };
    return {
      kind: "conv" as const,
      title: title.text,
      body,
      text: turns.filter((t) => t.role === "ai").map((t) => t.text).join("\n").slice(0, 6000),
      preview: turns.map((turn) => t("{0}：{1}", turn.role === "user" ? t("あなた") : "AI", turn.text)).join("\n"),
      masked: masked + title.count,
    };
  }
  const n = await getNote(db, id);
  if (!n) throw new UserError(t("ノートが見つかりません。"));
  let masked = 0;
  const parts = await Promise.all(
    n.parts
      .filter((p) => !SKIP.has(p.kind) && p.text.trim())
      .map(async (p) => {
        const m = maskPii(p.text);
        masked += m.count;
        return { key: p.key, kind: p.kind, name: await kindName(db, p.kind, p.label), text: m.text };
      }),
  );
  if (!parts.length) throw new UserError(t("中身を書いてから出してください。"));
  const title = maskPii(n.title || parts[0]!.text);
  const body: NoteBody = { parts, links: n.links.map((l) => [l[0], l[1], l[2]?.label ?? ""]) };
  return {
    kind: "note" as const,
    title: title.text,
    body,
    text: parts.map((p) => p.text).join("\n").slice(0, 6000),
    preview: parts.map((p) => t("{0}：{1}", p.name, p.text)).join("\n"),
    masked: masked + title.count,
  };
}

export async function previewShare(ctx: GCtx, kind: "conv" | "note", id: number) {
  const s = await snapshot(ctx.personal(ctx.me), kind, id);
  const had = (await ctx.g.prepare("SELECT id FROM items WHERE by = ? AND kind = ? AND src = ?").get(ctx.me, s.kind, id)) as { id: number } | undefined;
  return { kind: s.kind, title: s.title, text: s.preview.slice(0, 1500), masked: s.masked, shared: had?.id ?? null };
}

export interface Near {
  id: number;
  kind: ItemRow["kind"];
  by: string;
  title: string;
  day: string;
  /** まとめたノートがある（聞いたこと）、またはノートそのもの */
  noted: boolean;
}

/**
 * 自分の聞いたこと・ノートをプロジェクトに出す（出し直すと写しを新しくする）。
 * 出したあと、ほかの人が出した近いもの（もう誰かが聞いています）を返す。
 */
export async function share(ctx: GCtx, kind: "conv" | "note", srcId: number, opts: { memo?: string; unsure?: boolean; forRef?: string } = {}) {
  const { g, me } = ctx;
  const s = await snapshot(ctx.personal(me), kind, srcId);
  const [emb] = await embedder().embed([`${s.title}\n${s.text}`.slice(0, 1200)]);
  const memo = String(opts.memo ?? "").replace(/\s+/g, " ").trim().slice(0, 120);
  const old = (await g.prepare("SELECT id FROM items WHERE by = ? AND kind = ? AND src = ?").get(me, s.kind, srcId)) as { id: number } | undefined;
  let id: number;
  if (old) {
    await g.prepare("UPDATE items SET title = ?, body = ?, text = ?, memo = ?, unsure = ?, day = ?, emb = ?, for_ref = CASE WHEN ? != '' THEN ? ELSE for_ref END WHERE id = ?").run(
      s.title,
      JSON.stringify(s.body),
      s.text,
      memo,
      opts.unsure ? 1 : 0,
      ctx.today,
      toBlob(emb!),
      opts.forRef ?? "",
      opts.forRef ?? "",
      old.id,
    );
    id = old.id;
  } else {
    id = Number(
      (await g
        .prepare("INSERT INTO items(kind, by, src, title, body, text, memo, unsure, day, emb, for_ref) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(s.kind, me, srcId, s.title, JSON.stringify(s.body), s.text, memo, opts.unsure ? 1 : 0, ctx.today, toBlob(emb!), opts.forRef ?? "")).lastInsertRowid,
    );
  }
  if (opts.forRef) await answerRef(ctx, opts.forRef, id);
  await categorize(ctx);
  const near = await nearItems(g, id, emb!, (r) => r.by !== me);
  return { id, near, project: ctx.pid };
}

/**
 * カテゴリがまだ決まっていないものを、AI にまとめて分けてもらう（今あるカテゴリに入れるか、新しく作る）。
 * AI を使えないとき・頼めなかったときは何もしない（近いものどうしでまとめて見せ、次に出したときにもう一度頼む）。
 */
async function categorize(ctx: GCtx): Promise<void> {
  const rows = (await ctx.g.prepare("SELECT id, title, cat FROM items ORDER BY id").all()) as { id: number; title: string; cat: string }[];
  const todo = rows.filter((r) => !r.cat);
  if (!todo.length) return;
  const names = [...new Set(rows.filter((r) => r.cat).map((r) => r.cat))];
  const hints = names.map((name) => ({ name, examples: rows.filter((r) => r.cat === name).slice(-3).map((r) => r.title) }));
  const sorted = await sortByAi(ctx.llm, hints, todo.map((r) => r.title), { single: true });
  if (!sorted) return;
  const set = ctx.g.prepare("UPDATE items SET cat = ? WHERE id = ? AND cat = ''");
  for (const [k, name] of sorted) await set.run(name, todo[k]!.id);
}

/** 近いもの（自分のものは除く）。埋め込みの近さだけで、AI は呼ばない。ほぼ同じ話だけを出す */
async function nearItems(g: GDB, id: number, emb: Float32Array, keep: (r: ItemRow) => boolean, limit = 3): Promise<Near[]> {
  const th = embedder().th.near;
  return ((await g.prepare("SELECT * FROM items WHERE id != ? AND emb IS NOT NULL").all(id)) as ItemRow[])
    .filter(keep)
    .map((r) => ({ r, s: dot(emb, fromBlob(r.emb)!) }))
    .filter((x) => x.s >= th)
    .sort((a, b) => b.s - a.s)
    .slice(0, limit)
    .map(({ r }) => ({ id: r.id, kind: r.kind, by: nameOf(r.by), title: r.title, day: r.day, noted: r.kind !== "conv" || !!r.answer }));
}

/* ───────── 共有の棚 ───────── */

/** つけられた補足・反対・質問の数 */
async function relCounts(g: GDB, id: number) {
  const out: Record<RelKind, number> = { add: 0, against: 0, ask: 0 };
  for (const r of (await g.prepare("SELECT kind, COUNT(*) n FROM rels WHERE b = ? GROUP BY kind").all(id)) as { kind: RelKind; n: number }[]) if (r.kind in out) out[r.kind] = r.n;
  return out;
}

async function rowView(g: GDB, me: string, r: ItemRow) {
  const ans = r.answer ? await item(g, r.answer) : undefined;
  return {
    id: r.id,
    kind: r.kind,
    by: nameOf(r.by),
    mine: r.by === me,
    title: r.title,
    memo: r.memo,
    unsure: !!r.unsure,
    day: r.day,
    taker: r.taker ? nameOf(r.taker) : null,
    takenByMe: r.taker === me,
    answer: ans ? { id: ans.id, title: ans.title, by: nameOf(ans.by) } : null,
    rels: await relCounts(g, r.id),
  };
}

/** 新しい順（日が同じなら、あとから出したもの） */
const newer = (a: { day: string; id: number }, b: { day: string; id: number }) => (a.day < b.day ? 1 : a.day > b.day ? -1 : b.id - a.id);

/** 出されたもの。カテゴリ（地図の円と同じまとまり）ごとに、カテゴリの中は新しい順。新しいものがあるカテゴリが上 */
export async function shelf(ctx: GCtx) {
  const rows = (await ctx.g.prepare("SELECT * FROM items").all()) as ItemRow[];
  const cats = categories(rows)
    .map((c) => ({ name: c.name, rows: [...c.rows].sort(newer) }))
    .sort((a, b) => newer(a.rows[0]!, b.rows[0]!));
  return Promise.all(cats.map(async (c) => ({ name: c.name, items: await Promise.all(c.rows.map((r) => rowView(ctx.g, ctx.me, r))) })));
}

export async function itemDetail(ctx: GCtx, id: number) {
  const { g, me } = ctx;
  const r = await item(g, id);
  if (!r) throw new UserError(t("見つかりません。"));
  const target = r.for_ref.startsWith("item:") ? await item(g, Number(r.for_ref.slice(5))) : undefined;
  const body = JSON.parse(r.body) as ConvBody | NoteBody;
  // 部品の名前は、出した人の言語で写しに残っている。最初からある部品は、見る人の言語にする
  if ("parts" in body) body.parts = body.parts.map((p) => ({ ...p, name: kindNameNow(p.kind, p.name) }));
  return {
    ...(await rowView(g, me, r)),
    body,
    near: r.emb ? await nearItems(g, id, fromBlob(r.emb)!, () => true, 5) : [],
    answers: target ? { id: target.id, title: target.title, by: nameOf(target.by) } : null,
    links: await relsOf(ctx, id),
  };
}

/** 「私がまとめる」（聞いたこと）。もう一度押すとやめる */
export async function take(ctx: GCtx, id: number, on: boolean) {
  const r = await item(ctx.g, id);
  if (!r || r.kind !== "conv") throw new UserError(t("聞いたことが見つかりません。"));
  if (on) {
    if (r.taker && r.taker !== ctx.me) throw new UserError(t("{0}がまとめています。", nameOf(r.taker)));
    await ctx.g.prepare("UPDATE items SET taker = ?, taken_day = ? WHERE id = ?").run(ctx.me, ctx.today, id);
  } else if (r.taker === ctx.me && !r.answer) (await ctx.g.prepare("UPDATE items SET taker = NULL WHERE id = ?").run(id));
  return { ok: true };
}

/** まとめる人が、自分の個人のデータにノートの下書きを作る（保存すると、チームに出して答えにする） */
export async function writeFor(ctx: GCtx, id: number): Promise<{ id: number }> {
  const r = await item(ctx.g, id);
  if (!r || r.kind !== "conv") throw new UserError(t("聞いたことが見つかりません。"));
  if (r.taker !== ctx.me) throw new UserError(t("先に「私がまとめる」を押してください。"));
  const db = ctx.personal(ctx.me);
  const body = JSON.parse(r.body) as ConvBody;
  const own = r.by === ctx.me && (await db.prepare("SELECT id FROM convs WHERE id = ?").get(r.src));
  const answer = body.turns.find((t) => t.role === "ai")?.text ?? "";
  const nid = await createNote(db, ctx.today, {
    title: r.title,
    sideConv: own ? r.src : null,
    parts: [
      { key: "q", kind: "q", label: "", text: r.title, x: 40, y: 140, w: 340, fromConv: null },
      { key: "s", kind: "sum", label: "", text: "", x: 40, y: 330, w: 340, fromConv: null },
      // ほかの人が聞いたことは、自分の「聞いたこと」には入れず、AI の答えの初めだけを部品にしておく
      ...(own ? [] : [{ key: "c", kind: "none", label: t("{0}が聞いたこと", nameOf(r.by)), text: answer.slice(0, 400), x: 420, y: 140, w: 340, fromConv: null }]),
    ],
    links: [],
  });
  await db.prepare("UPDATE notes SET team_for = ? WHERE id = ?").run(`p${ctx.pid}/item:${id}`, nid);
  return { id: nid };
}

/** チームのために書いたノートを保存したとき：チームに出して、聞いたこと・？ の答えにする（ctx は、そのノートの印のプロジェクト） */
export async function shareTeamNote(ctx: GCtx, noteId: number) {
  const n = await getNote(ctx.personal(ctx.me), noteId);
  if (!n?.teamFor) return null;
  // 補足・反対・質問のノートは、元のものの写し（key "c"）のほかに何か書いてあれば出す。ほかは「まとめ」が要る
  // 「書いて出す」のノートは、何か書いてあれば出す
  const ref = refOfTeamFor(n.teamFor);
  const free = ref === "new" || ref.startsWith("rel:");
  const ok = ref === "new" ? n.parts.some((p) => p.text.trim()) : free ? n.parts.some((p) => p.key !== "c" && p.text.trim()) : n.parts.some((p) => p.kind === "sum" && p.text.trim());
  if (!ok) return { shared: false, project: ctx.pid, need: free ? t("中身") : tc("足りないもの", "まとめ") };
  const r = await share(ctx, "note", noteId, ref === "new" ? {} : { forRef: ref });
  return { shared: true, item: r.id, project: ctx.pid };
}

async function answerRef(ctx: GCtx, ref: string, noteItem: number) {
  if (ref.startsWith("item:")) {
    await ctx.g.prepare("UPDATE items SET answer = ? WHERE id = ? AND kind = 'conv'").run(noteItem, Number(ref.slice(5)));
    await logReaction(ctx.personal(ctx.me), { stype: "team-answer", target: ref, reaction: "answered", method: "user" });
  } else if (ref.startsWith("rel:")) {
    const [, kind, b] = ref.split(":");
    await relate(ctx, noteItem, Number(b), kind);
  }
}

/* ───────── 関連：補足・反対・質問 ───────── */

export const REL_KINDS = { add: "補足", against: "反対", ask: "質問" } as const;
export type RelKind = keyof typeof REL_KINDS;
/** 関係の名前（その人の言語で） */
const relName = (k: RelKind): string => t(REL_KINDS[k] ?? REL_KINDS.add);
const relKindOf = (v: unknown): RelKind => {
  if (typeof v === "string" && Object.hasOwn(REL_KINDS, v)) return v as RelKind;
  throw new UserError(t("補足・反対・質問から選んでください。"));
};

/** 補足・反対・質問をつけられる、ほかの人が出したもの */
async function othersItem(ctx: GCtx, id: number) {
  const b = await item(ctx.g, id);
  if (!b) throw new UserError(t("見つかりません。"));
  if (b.by === ctx.me) throw new UserError(t("自分が出したものには、つけられません。"));
  return b;
}

/** 自分が出したもの a を、ほかの人が出したもの b につなぐ（つなぎ直すと種類を変える） */
export async function relate(ctx: GCtx, a: number, b: number, kind: unknown) {
  const k = relKindOf(kind);
  await othersItem(ctx, b);
  const x = await item(ctx.g, a);
  if (!x || x.by !== ctx.me) throw new UserError(t("自分が出したものから選んでください。"));
  (await ctx.g
    .prepare("INSERT INTO rels(a, b, kind, by, day) VALUES (?, ?, ?, ?, ?) ON CONFLICT(a, b) DO UPDATE SET kind = excluded.kind")
    .run(a, b, k, ctx.me, ctx.today));
  return { ok: true };
}

/** つないだ人だけが外せる */
export async function unrelate(ctx: GCtx, relId: number) {
  const rel = (await ctx.g.prepare("SELECT a, b, kind FROM rels WHERE id = ? AND by = ?").get(relId, ctx.me)) as { a: number; b: number; kind: string } | undefined;
  if (!rel) throw new UserError(t("外せませんでした。"));
  await ctx.g.prepare("DELETE FROM rels WHERE id = ?").run(relId);
  // 「新しく書く」で書いたノートなら、その印も消す（保存し直しても、またつながらないように）
  const a = await item(ctx.g, rel.a);
  if (a?.for_ref === `rel:${rel.kind}:${rel.b}`) {
    await ctx.g.prepare("UPDATE items SET for_ref = '' WHERE id = ?").run(a.id);
    if (a.kind !== "conv") (await ctx.personal(a.by).prepare("UPDATE notes SET team_for = '' WHERE id = ? AND team_for = ?").run(a.src, `p${ctx.pid}/rel:${rel.kind}:${rel.b}`));
  }
  return { ok: true };
}

/** 中身の画面に出す関連：つけられたもの（in）と、これがつけているもの（out） */
async function relsOf(ctx: GCtx, id: number) {
  const rows = (await ctx.g.prepare("SELECT * FROM rels WHERE a = ? OR b = ? ORDER BY day DESC, id DESC").all(id, id)) as { id: number; a: number; b: number; kind: RelKind; by: string; day: string }[];
  const out = [];
  for (const r of rows) {
    const other = await item(ctx.g, r.a === id ? r.b : r.a);
    if (!other) continue;
    out.push({ id: r.id, dir: r.b === id ? ("in" as const) : ("out" as const), kind: r.kind, day: r.day, mine: r.by === ctx.me, item: { id: other.id, kind: other.kind, title: other.title, by: nameOf(other.by) } });
  }
  return out;
}

/** 「出したものから選ぶ」の候補：自分が出したもの（まだつないでいないもの）。近いものが上 */
export async function relCandidates(ctx: GCtx, b: number) {
  const target = await othersItem(ctx, b);
  const v = target.emb ? fromBlob(target.emb) : null;
  return ((await ctx.g.prepare("SELECT * FROM items WHERE by = ? AND id NOT IN (SELECT a FROM rels WHERE b = ?)").all(ctx.me, b)) as ItemRow[])
    .map((r) => ({ r, s: v && r.emb ? dot(v, fromBlob(r.emb)!) : 0 }))
    .sort((x, y) => y.s - x.s || newer(x.r, y.r))
    .slice(0, 20)
    .map(({ r }) => ({ id: r.id, kind: r.kind, title: r.title, day: r.day }));
}

/** 「新しく書く」：自分の個人のデータにノートの下書きを作る（保存すると、チームに出して b につながる） */
export async function writeRel(ctx: GCtx, b: number, kind: unknown): Promise<{ id: number }> {
  const k = relKindOf(kind);
  const it = await othersItem(ctx, b);
  const body = JSON.parse(it.body) as ConvBody | NoteBody;
  const excerpt =
    "turns" in body
      ? (body.turns.find((x) => x.role === "ai")?.text ?? "")
      : (body.parts.find((p) => p.kind === "sum" && p.text.trim()) ?? body.parts.find((p) => p.text.trim()))?.text ?? "";
  const db = ctx.personal(ctx.me);
  await dropEmptyDrafts(db);
  const nid = await createNote(db, ctx.today, {
    title: t("{0}への{1}", it.title, relName(k)),
    parts: [
      // 元のもの（ほかの人のもの）は、初めだけを写しておく
      { key: "c", kind: "none", label: it.kind === "conv" ? t("{0}の聞いたこと", nameOf(it.by)) : t("{0}のノート", nameOf(it.by)), text: `${it.title}\n${excerpt}`.slice(0, 400), x: 40, y: 140, w: 340, fromConv: null },
      { key: "s", kind: k === "ask" ? "q" : "sum", label: relName(k), text: "", x: 420, y: 140, w: 340, fromConv: null },
    ],
    links: [["c", "s", { dir: "<" }]],
  });
  await db.prepare("UPDATE notes SET team_for = ? WHERE id = ?").run(`p${ctx.pid}/rel:${k}:${b}`, nid);
  return { id: nid };
}

/**
 * 「書いて出す」「新しく書く」で作ったまま、何も書かずに離れたノートを消す（空の下書きを残さない）。
 * 元のものの写し（key "c"）と、はじめから入れてある題は、書いたうちに数えない。保存したものは消さない。
 */
export async function dropEmptyDraft(db: DB, id: number): Promise<boolean> {
  const n = await getNote(db, id);
  if (!n || n.status === "saved" || !n.teamFor) return false;
  const ref = refOfTeamFor(n.teamFor);
  if (ref !== "new" && !ref.startsWith("rel:")) return false;
  if (n.parts.some((p) => p.key !== "c" && p.text.trim())) return false;
  if (ref === "new" && n.title.trim()) return false;
  await deleteNote(db, id);
  return true;
}
const dropEmptyDrafts = async (db: DB) => {
  for (const r of (await db.prepare("SELECT id FROM notes WHERE status != 'saved' AND team_for != ''").all()) as { id: number }[]) await dropEmptyDraft(db, r.id);
};

/** 「書いて出す」：自分の個人のデータに白紙のノートを作る（保存すると、このプロジェクトに出る） */
export async function writeNew(ctx: GCtx): Promise<{ id: number }> {
  const db = ctx.personal(ctx.me);
  await dropEmptyDrafts(db);
  const nid = await createNote(db, ctx.today, { parts: [{ key: "s", kind: "sum", label: "", text: "", x: 40, y: 140, w: 340, fromConv: null }], links: [] });
  await db.prepare("UPDATE notes SET team_for = ? WHERE id = ?").run(`p${ctx.pid}/new`, nid);
  return { id: nid };
}

/* ───────── 個人とつなぐ：出したものの印・自分あて ───────── */

/** 自分が出したもの（個人の聞いたこと・ノートの番号ごと）。まとめた人と、つけられた数 */
export async function myShares(ctx: GCtx, projectName: string) {
  const rows = (await ctx.g.prepare("SELECT * FROM items WHERE by = ?").all(ctx.me)) as ItemRow[];
  return Promise.all(rows.map(async (r) => {
    const ans = r.answer ? await item(ctx.g, r.answer) : undefined;
    return {
      kind: r.kind === "conv" ? ("conv" as const) : ("note" as const),
      src: r.src,
      item: r.id,
      project: ctx.pid,
      projectName,
      answeredBy: ans && ans.by !== ctx.me ? nameOf(ans.by) : null,
      rels: await relCounts(ctx.g, r.id),
    };
  }));
}

/** 自分あて：自分が出したものに、ほかの人がしたこと（まとめた・まとめ始めた・補足などをつけた） */
export async function forMe(ctx: GCtx, projectName: string) {
  const { g, me } = ctx;
  type Ev = { key: string; day: string; who: string; text: string; item: number; project: number; projectName: string };
  const out: Ev[] = [];
  const add = (e: Omit<Ev, "project" | "projectName">) => out.push({ ...e, project: ctx.pid, projectName });
  for (const r of (await g.prepare("SELECT * FROM items WHERE by = ? AND kind = 'conv' AND taker IS NOT NULL AND taker != ?").all(me, me)) as ItemRow[]) {
    const ans = r.answer ? await item(g, r.answer) : undefined;
    if (ans) add({ key: `ans:${ctx.pid}:${r.id}`, day: ans.day, who: nameOf(ans.by), text: t("「{0}」をまとめました", r.title), item: ans.id });
    else add({ key: `take:${ctx.pid}:${r.id}:${r.taker}`, day: r.taken_day, who: nameOf(r.taker), text: t("「{0}」をまとめ始めました", r.title), item: r.id });
  }
  for (const r of (await g.prepare("SELECT r.id, r.a, r.kind, r.by, r.day, i.title FROM rels r JOIN items i ON i.id = r.b WHERE i.by = ? AND r.by != ?").all(me, me)) as { id: number; a: number; kind: RelKind; by: string; day: string; title: string }[])
    add({ key: `rel:${ctx.pid}:${r.id}`, day: r.day, who: nameOf(r.by), text: t("「{0}」に{1}をつけました", r.title, relName(r.kind)), item: r.a });
  return out;
}

/* ───────── 共有の地図 ───────── */

/** 古い順（日が同じなら、先に出したもの） */
const older = (a: { day: string; id: number }, b: { day: string; id: number }) => (a.day < b.day ? -1 : a.day > b.day ? 1 : a.id - b.id);

/** 出されたものを、近いものどうしまとめる（古いものから。まとまりの最初のものと近ければ入る） */
function topics(rows: ItemRow[]) {
  const th = embedder().th.near;
  const out: ItemRow[][] = [];
  for (const r of [...rows].sort(older)) {
    const v = r.emb ? fromBlob(r.emb)! : null;
    const hit = v && out.find((t) => t[0]!.emb && dot(fromBlob(t[0]!.emb)!, v) >= th);
    if (hit) hit.push(r);
    else out.push([r]);
  }
  return out;
}

/**
 * カテゴリ：地図の円と同じまとまり。id は地図の円の番号と同じ。
 * AI が名前を決めたものは、その名前ごと。まだ決まっていないものは、近いものどうしでまとめ、最初のものの題を名前にする。
 */
function categories(rows: ItemRow[]) {
  const named = new Map<string, ItemRow[]>();
  for (const r of [...rows].sort(older)) if (r.cat) named.set(r.cat, [...(named.get(r.cat) ?? []), r]);
  return [...[...named].map(([name, rs]) => ({ name, rows: rs })), ...topics(rows.filter((r) => !r.cat)).map((t) => ({ name: t[0]!.title, rows: [...t] }))].map((c, i) => ({ id: i + 1, ...c }));
}

/** 共有の地図：みんなが出した聞いたことやノートを、近いものどうしの円に並べる */
export async function teamMap(ctx: GCtx) {
  const rows = (await ctx.g.prepare("SELECT * FROM items").all()) as ItemRow[];
  const ids = new Set(rows.map((r) => r.id));
  const clusters = categories(rows).map((c) => ({
    id: c.id,
    name: c.name,
    items: c.rows.map((r) => ({ id: r.id, kind: r.kind, by: nameOf(r.by), title: r.title, day: r.day, mine: r.by === ctx.me })),
  }));
  const links: { a: number; b: number; type: string }[] = [
    ...rows.filter((r) => r.answer && ids.has(r.answer)).map((r) => ({ a: r.answer!, b: r.id, type: "answer" })),
    // 補足・反対・質問（つけたもの → 元のもの）
    ...((await ctx.g.prepare("SELECT a, b, kind FROM rels").all()) as { a: number; b: number; kind: string }[]).filter((l) => ids.has(l.a) && ids.has(l.b)).map((l) => ({ a: l.a, b: l.b, type: l.kind })),
  ];
  // 個人の地図と同じ形：まとまりを円にして並べ、点を円の中に広げる
  const circles = packCircles(clusters.map((c) => ({ id: c.id, name: c.name, n: c.items.length, at: null })));
  const byId = new Map(circles.map((c) => [c.id, c]));
  const nodes = clusters.flatMap((c) => {
    const o = byId.get(c.id)!;
    return c.items.map((it, i) => {
      // ひまわりの種の並び（円の中に均等に散らしてから、spread で離す）
      const d = o.r * 0.6 * Math.sqrt((i + 0.5) / c.items.length);
      const a = i * 2.39996;
      return { ref: `g${it.id}`, kind: it.kind, label: it.title, by: it.by, mine: it.mine, day: it.day, theme: c.id, x: o.cx + d * Math.cos(a), y: o.cy + d * Math.sin(a) };
    });
  });
  // 円の上に名前があるので、点は少し下に寄せて広げる
  spread(nodes, circles.map((c) => ({ ...c, cy: c.cy + 20, r: c.r - 20 })), new Set());
  const count = (k: string) => rows.filter((r) => r.kind === k).length;
  return {
    themes: circles,
    nodes,
    rels: links.map((l) => ({ a: `g${l.a}`, b: `g${l.b}`, kind: l.type })),
    counts: { notes: count("note"), convs: count("conv") },
  };
}

/** 開発用：メンバーの一覧と、今のメンバー */
export function members(me: string) {
  return { me, members: MEMBERS.map((m) => ({ ...m })) };
}
