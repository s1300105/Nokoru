import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { maskPii } from "./convs/pii.js";
import { readTurns } from "./convs/store.js";
import type { DB } from "./db.js";
import { dot, embedder, fromBlob, toBlob } from "./embed.js";
import { LlmError, type Llm } from "./llm/index.js";
import { findConflict } from "./llm/tasks.js";
import { logReaction } from "./log.js";
import { UserError } from "./map.js";
import { BLUEPRINT, createNote, getNote, kindName, updateNote, type Bp } from "./notes.js";

/**
 * グループ（プロジェクト）：メンバーが、自分の聞いたこと・ノート・問いの設計図から選んだものだけを「出す」。
 * 出したものは、出した人の個人のデータとは別の、グループのデータに写しを置く（個人情報は伏せてから）。
 *   - 共有の棚：出されたもの。まだ誰もまとめていない聞いたことが上。「私がまとめる」
 *   - もう誰かが聞いています：出したとき、ほかの人が出した近いものを知らせる（埋め込みの近さだけ）
 *   - 食い違い：ほかの人が出した近いものと、結論が逆になっていないかを AI が見る（どちらが正しいかは決めない）
 *   - チームの ？：みんなの問いの設計図の ？ を集める。「私が調べる」と名乗った人のノートで、全員の ？ が埋まる
 * ログインとクラウドはまだない。開発用に、メンバー（A・B・C さん）を画面で切り替える。
 */

export type GDB = Database.Database;

/** 開発用のメンバー（ログインができたら、本当のメンバーに置き換える） */
export const MEMBERS = [
  { id: "a", name: "Aさん" },
  { id: "b", name: "Bさん" },
  { id: "c", name: "Cさん" },
] as const;
export const isMember = (v: unknown): v is string => MEMBERS.some((m) => m.id === v);
const nameOf = (id: string | null | undefined) => MEMBERS.find((m) => m.id === id)?.name ?? "";

const MIGRATIONS = [
  `
  -- 出されたもの（写し）。kind：conv＝聞いたこと／note＝ノート／bp＝問いの設計図
  CREATE TABLE items (
    id INTEGER PRIMARY KEY,
    kind TEXT NOT NULL,
    by TEXT NOT NULL,                  -- 出した人
    src INTEGER NOT NULL,              -- 出した人の個人のデータでの番号
    title TEXT NOT NULL,
    body TEXT NOT NULL,                -- 中身（JSON。個人情報は伏せ済み）
    text TEXT NOT NULL,                -- 照らし合わせに使う本文（伏せ済み）
    memo TEXT NOT NULL DEFAULT '',     -- 出すときの一言
    unsure INTEGER NOT NULL DEFAULT 0, -- まだよく分かっていない
    day TEXT NOT NULL,
    emb BLOB,
    taker TEXT,                        -- 「私がまとめる」と名乗った人（聞いたこと）
    answer INTEGER,                    -- まとめたノート（聞いたこと）
    for_ref TEXT NOT NULL DEFAULT '',  -- このノートが答えているもの（"item:番号" か "gap:番号:key"）
    UNIQUE (by, kind, src)
  );
  -- 食い違い：a と b の結論が逆。verdict は確かめた結果（a・b・both。まだなら空）
  CREATE TABLE conflicts (
    id INTEGER PRIMARY KEY,
    a INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    b INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    point TEXT NOT NULL,
    a_quote TEXT NOT NULL,
    b_quote TEXT NOT NULL,
    day TEXT NOT NULL,
    verdict TEXT NOT NULL DEFAULT '',
    memo TEXT NOT NULL DEFAULT '',
    judged_by TEXT,
    UNIQUE (a, b)
  );
  -- チームの ？：「私が調べる」と、埋めたノート。ref は "設計図の共有の番号:部品の key"
  CREATE TABLE gap_claims (
    ref TEXT PRIMARY KEY,
    taker TEXT NOT NULL,
    answer INTEGER
  );
  `,
];

export function openGroupDb(file: string): GDB {
  if (file !== ":memory:") mkdirSync(path.dirname(file), { recursive: true });
  const g = new Database(file);
  g.pragma("journal_mode = WAL");
  g.pragma("foreign_keys = ON");
  const version = g.pragma("user_version", { simple: true }) as number;
  for (let v = version; v < MIGRATIONS.length; v++)
    g.transaction(() => {
      g.exec(MIGRATIONS[v]!);
      g.pragma(`user_version = ${v + 1}`);
    })();
  return g;
}

export interface GCtx {
  g: GDB;
  /** 今使っているメンバー */
  me: string;
  llm: Llm;
  today: string;
  /** メンバーの個人のデータ */
  personal: (member: string) => DB;
}

interface ItemRow {
  id: number;
  kind: "conv" | "note" | "bp";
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
}
export interface ConvBody {
  ai: string;
  turns: { role: "user" | "ai"; text: string }[];
}
export interface NoteBody {
  parts: { key: string; kind: string; name: string; text: string; bp?: { state: Bp["state"]; need: string } }[];
  links: [string, string, string][];
}

const norm = (t: string) => t.replace(/[\s「」『』"“”]/g, "");
const item = (g: GDB, id: number) => g.prepare("SELECT * FROM items WHERE id = ?").get(id) as ItemRow | undefined;
const SKIP = new Set(["frame", "oval", "tl"]);

/* ───────── 出す ───────── */

/** 出す前に本人が確かめる中身（個人情報を伏せたあと）と、伏せた数 */
function snapshot(db: DB, kind: "conv" | "note", id: number) {
  if (kind === "conv") {
    const c = db.prepare("SELECT id, title, ai FROM convs WHERE id = ? AND merged_into IS NULL").get(id) as { id: number; title: string; ai: string } | undefined;
    if (!c) throw new UserError("聞いたことが見つかりません。");
    let masked = 0;
    const turns = readTurns(db, id)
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
      preview: turns.map((t) => `${t.role === "user" ? "あなた" : "AI"}：${t.text}`).join("\n"),
      masked: masked + title.count,
    };
  }
  const n = getNote(db, id);
  if (!n) throw new UserError("ノートが見つかりません。");
  let masked = 0;
  const parts = n.parts
    .filter((p) => !SKIP.has(p.kind) && p.text.trim())
    .map((p) => {
      const m = maskPii(p.text);
      masked += m.count;
      return { key: p.key, kind: p.kind, name: kindName(db, p.kind, p.label), text: m.text, ...(p.bp ? { bp: { state: p.bp.state, need: p.bp.need ?? p.text } } : {}) };
    });
  if (!parts.length) throw new UserError("中身を書いてから出してください。");
  const title = maskPii(n.title || parts[0]!.text);
  const body: NoteBody = { parts, links: n.links.map((l) => [l[0], l[1], l[2]?.label ?? ""]) };
  return {
    kind: n.template === BLUEPRINT ? ("bp" as const) : ("note" as const),
    title: title.text,
    body,
    text: parts.map((p) => p.text).join("\n").slice(0, 6000),
    preview: parts.map((p) => `${p.name}：${p.text}`).join("\n"),
    masked: masked + title.count,
  };
}

export function previewShare(ctx: GCtx, kind: "conv" | "note", id: number) {
  const s = snapshot(ctx.personal(ctx.me), kind, id);
  const had = ctx.g.prepare("SELECT id FROM items WHERE by = ? AND kind = ? AND src = ?").get(ctx.me, s.kind, id) as { id: number } | undefined;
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
 * 自分の聞いたこと・ノート・設計図をプロジェクトに出す（出し直すと写しを新しくする）。
 * 出したあと、ほかの人が出した近いもの（もう誰かが聞いています）と、結論の食い違いを探して返す。
 */
export async function share(ctx: GCtx, kind: "conv" | "note", srcId: number, opts: { memo?: string; unsure?: boolean; forRef?: string } = {}) {
  const { g, me } = ctx;
  const s = snapshot(ctx.personal(me), kind, srcId);
  const [emb] = await embedder().embed([`${s.title}\n${s.text}`.slice(0, 1200)]);
  const memo = String(opts.memo ?? "").replace(/\s+/g, " ").trim().slice(0, 120);
  const old = g.prepare("SELECT id FROM items WHERE by = ? AND kind = ? AND src = ?").get(me, s.kind, srcId) as { id: number } | undefined;
  let id: number;
  if (old) {
    g.prepare("UPDATE items SET title = ?, body = ?, text = ?, memo = ?, unsure = ?, day = ?, emb = ?, for_ref = CASE WHEN ? != '' THEN ? ELSE for_ref END WHERE id = ?").run(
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
      g
        .prepare("INSERT INTO items(kind, by, src, title, body, text, memo, unsure, day, emb, for_ref) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(s.kind, me, srcId, s.title, JSON.stringify(s.body), s.text, memo, opts.unsure ? 1 : 0, ctx.today, toBlob(emb!), opts.forRef ?? "").lastInsertRowid,
    );
  }
  if (opts.forRef) await answerRef(ctx, opts.forRef, id);
  const near = nearItems(g, id, emb!, (r) => r.by !== me);
  const conflicts = await findConflicts(ctx, id);
  return { id, near, conflicts };
}

/** 近いもの（自分のものは除く）。埋め込みの近さだけで、AI は呼ばない */
function nearItems(g: GDB, id: number, emb: Float32Array, keep: (r: ItemRow) => boolean, limit = 3): Near[] {
  const th = embedder().th.related;
  return (g.prepare("SELECT * FROM items WHERE id != ? AND emb IS NOT NULL").all(id) as ItemRow[])
    .filter(keep)
    .map((r) => ({ r, s: dot(emb, fromBlob(r.emb)!) }))
    .filter((x) => x.s >= th)
    .sort((a, b) => b.s - a.s)
    .slice(0, limit)
    .map(({ r }) => ({ id: r.id, kind: r.kind, by: nameOf(r.by), title: r.title, day: r.day, noted: r.kind !== "conv" || !!r.answer }));
}

/** 出したものと、ほかの人が出した近いもの（聞いたこと・ノート）の結論が逆になっていないかを見る */
async function findConflicts(ctx: GCtx, id: number): Promise<number[]> {
  const { g } = ctx;
  const me = item(g, id)!;
  if (me.kind === "bp") return [];
  const emb = fromBlob(me.emb)!;
  const th = embedder().th.related;
  const cands = (g.prepare("SELECT * FROM items WHERE by != ? AND kind != 'bp' AND emb IS NOT NULL").all(me.by) as ItemRow[])
    .map((r) => ({ r, s: dot(emb, fromBlob(r.emb)!) }))
    .filter((x) => x.s >= th)
    .sort((a, b) => b.s - a.s)
    .slice(0, 3);
  const found: number[] = [];
  for (const { r } of cands) {
    const [a, b] = me.id < r.id ? [me, r] : [r, me];
    // まとめたノートと、まとめた元の聞いたことは比べない
    if (a.for_ref === `item:${b.id}` || b.for_ref === `item:${a.id}`) continue;
    if (g.prepare("SELECT 1 FROM conflicts WHERE a = ? AND b = ?").get(a.id, b.id)) continue;
    let out;
    try {
      out = await ctx.llm.run(findConflict, { a: { title: a.title, text: a.text }, b: { title: b.title, text: b.text } });
    } catch (e) {
      if (e instanceof LlmError) continue;
      throw e;
    }
    // 両方の文が本文にそのままあるときだけ（言い換えや作り話は捨てる）
    if (!out.conflict || !out.aQuote || !out.bQuote || !norm(a.text).includes(norm(out.aQuote)) || !norm(b.text).includes(norm(out.bQuote))) continue;
    const cid = Number(
      g.prepare("INSERT INTO conflicts(a, b, point, a_quote, b_quote, day) VALUES (?, ?, ?, ?, ?, ?)").run(a.id, b.id, out.point, out.aQuote, out.bQuote, ctx.today).lastInsertRowid,
    );
    found.push(cid);
  }
  return found;
}

/* ───────── 共有の棚 ───────── */

const openConflicts = (g: GDB, id: number) => (g.prepare("SELECT COUNT(*) n FROM conflicts WHERE (a = ? OR b = ?) AND verdict = ''").get(id, id) as { n: number }).n;

function rowView(g: GDB, me: string, r: ItemRow) {
  const ans = r.answer ? item(g, r.answer) : undefined;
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
    conflicts: openConflicts(g, r.id),
  };
}

/** 出されたもの。まだ誰もまとめていない聞いたことが上、あとは新しい順 */
export function shelf(ctx: GCtx) {
  const rows = ctx.g.prepare("SELECT * FROM items ORDER BY day DESC, id DESC").all() as ItemRow[];
  const open = (r: ItemRow) => (r.kind === "conv" && !r.answer ? 0 : 1);
  return [...rows].sort((a, b) => open(a) - open(b)).map((r) => rowView(ctx.g, ctx.me, r));
}

export function itemDetail(ctx: GCtx, id: number) {
  const { g, me } = ctx;
  const r = item(g, id);
  if (!r) throw new UserError("見つかりません。");
  const target = r.for_ref.startsWith("item:") ? item(g, Number(r.for_ref.slice(5))) : undefined;
  return {
    ...rowView(g, me, r),
    body: JSON.parse(r.body) as ConvBody | NoteBody,
    near: r.emb ? nearItems(g, id, fromBlob(r.emb)!, () => true, 5) : [],
    conflicts: conflictList(ctx).filter((c) => c.a.id === id || c.b.id === id),
    answers: target ? { id: target.id, title: target.title, by: nameOf(target.by) } : null,
  };
}

/** 「私がまとめる」（聞いたこと）。もう一度押すとやめる */
export function take(ctx: GCtx, id: number, on: boolean) {
  const r = item(ctx.g, id);
  if (!r || r.kind !== "conv") throw new UserError("聞いたことが見つかりません。");
  if (on) {
    if (r.taker && r.taker !== ctx.me) throw new UserError(`${nameOf(r.taker)}がまとめています。`);
    ctx.g.prepare("UPDATE items SET taker = ? WHERE id = ?").run(ctx.me, id);
  } else if (r.taker === ctx.me && !r.answer) ctx.g.prepare("UPDATE items SET taker = NULL WHERE id = ?").run(id);
  return { ok: true };
}

/** まとめる人が、自分の個人のデータにノートの下書きを作る（保存すると、チームに出して答えにする） */
export function writeFor(ctx: GCtx, id: number): { id: number } {
  const r = item(ctx.g, id);
  if (!r || r.kind !== "conv") throw new UserError("聞いたことが見つかりません。");
  if (r.taker !== ctx.me) throw new UserError("先に「私がまとめる」を押してください。");
  const db = ctx.personal(ctx.me);
  const body = JSON.parse(r.body) as ConvBody;
  const own = r.by === ctx.me && db.prepare("SELECT id FROM convs WHERE id = ?").get(r.src);
  const answer = body.turns.find((t) => t.role === "ai")?.text ?? "";
  const nid = createNote(db, ctx.today, {
    title: r.title,
    sideConv: own ? r.src : null,
    parts: [
      { key: "q", kind: "q", label: "", text: r.title, x: 40, y: 140, w: 340, fromConv: null },
      { key: "s", kind: "sum", label: "", text: "", x: 40, y: 330, w: 340, fromConv: null },
      // ほかの人が聞いたことは、自分の「聞いたこと」には入れず、AI の答えの初めだけを部品にしておく
      ...(own ? [] : [{ key: "c", kind: "none", label: `${nameOf(r.by)}が聞いたこと`, text: answer.slice(0, 400), x: 420, y: 140, w: 340, fromConv: null }]),
    ],
    links: [],
  });
  db.prepare("UPDATE notes SET team_for = ? WHERE id = ?").run(`item:${id}`, nid);
  return { id: nid };
}

/** チームのために書いたノートを保存したとき：チームに出して、聞いたこと・？ の答えにする */
export async function shareTeamNote(ctx: GCtx, noteId: number) {
  const n = getNote(ctx.personal(ctx.me), noteId);
  if (!n?.teamFor) return null;
  const sum = n.parts.some((p) => p.kind === "sum" && p.text.trim());
  if (!sum) return { shared: false };
  const r = await share(ctx, "note", noteId, { forRef: n.teamFor });
  return { shared: true, item: r.id };
}

async function answerRef(ctx: GCtx, ref: string, noteItem: number) {
  if (ref.startsWith("item:")) {
    ctx.g.prepare("UPDATE items SET answer = ? WHERE id = ? AND kind = 'conv'").run(noteItem, Number(ref.slice(5)));
    logReaction(ctx.personal(ctx.me), { stype: "team-answer", target: ref, reaction: "answered", method: "user" });
  } else if (ref.startsWith("gap:")) await fillGap(ctx, ref.slice(4), noteItem);
}

/* ───────── 食い違い ───────── */

export function conflictList(ctx: GCtx) {
  const rows = ctx.g.prepare("SELECT * FROM conflicts ORDER BY verdict != '', day DESC, id DESC").all() as {
    id: number;
    a: number;
    b: number;
    point: string;
    a_quote: string;
    b_quote: string;
    day: string;
    verdict: string;
    memo: string;
    judged_by: string | null;
  }[];
  return rows.map((c) => {
    const side = (id: number, quote: string) => {
      const r = item(ctx.g, id)!;
      return { id, kind: r.kind, by: nameOf(r.by), title: r.title, quote };
    };
    return {
      id: c.id,
      point: c.point,
      day: c.day,
      a: side(c.a, c.a_quote),
      b: side(c.b, c.b_quote),
      verdict: c.verdict as "" | "a" | "b" | "both",
      memo: c.memo,
      judgedBy: c.judged_by ? nameOf(c.judged_by) : null,
    };
  });
}

/** 確かめた結果：a・b が正しかった、both＝どちらも条件しだい。空に戻すこともできる */
export function judge(ctx: GCtx, id: number, verdict: string, memo: string) {
  if (!["", "a", "b", "both"].includes(verdict)) throw new UserError("結果が正しくありません。");
  const r = ctx.g
    .prepare("UPDATE conflicts SET verdict = ?, memo = ?, judged_by = ? WHERE id = ?")
    .run(verdict, String(memo ?? "").replace(/\s+/g, " ").trim().slice(0, 200), verdict ? ctx.me : null, id);
  if (!r.changes) throw new UserError("見つかりません。");
  return { ok: true };
}

/* ───────── チームの ？ ───────── */

interface GapRef {
  ref: string;
  item: number;
  by: string;
  bpTitle: string;
  text: string;
  label: string;
}

// 文の埋め込み（同じ文は覚えておく）
const embCache = new Map<string, Float32Array>();
async function embAll(texts: string[]) {
  const todo = [...new Set(texts)].filter((t) => !embCache.has(t));
  if (todo.length) (await embedder().embed(todo)).forEach((v, i) => embCache.set(todo[i]!, v));
  return (t: string) => embCache.get(t)!;
}

/**
 * 近い ？ をまとめる：？ の文が近く、設計図の問いも近いものどうし（別の問いの、同じ言い回しの ？ は混ぜない）。
 * 1つのまとまりに、同じ設計図の ？ は1つだけ。
 */
async function gapClusters(g: GDB) {
  const refs: GapRef[] = [];
  for (const r of g.prepare("SELECT * FROM items WHERE kind = 'bp' ORDER BY id").all() as ItemRow[]) {
    const body = JSON.parse(r.body) as NoteBody;
    for (const p of body.parts)
      if (p.bp && p.bp.state !== "known")
        refs.push({ ref: `${r.id}:${p.key}`, item: r.id, by: r.by, bpTitle: r.title, text: p.bp.need || p.text, label: p.kind === "gap" && p.name !== "？" ? p.name : "" });
  }
  const v = await embAll(refs.flatMap((r) => [r.text, r.bpTitle]));
  const { near, related } = embedder().th;
  const groups: GapRef[][] = [];
  for (const r of refs) {
    const hit = groups.find((gr) => !gr.some((x) => x.item === r.item) && dot(v(gr[0]!.text), v(r.text)) >= near && dot(v(gr[0]!.bpTitle), v(r.bpTitle)) >= related);
    if (hit) hit.push(r);
    else groups.push([r]);
  }
  return groups;
}

const claimOf = (g: GDB, ref: string) => g.prepare("SELECT taker, answer FROM gap_claims WHERE ref = ?").get(ref) as { taker: string; answer: number | null } | undefined;

/** みんなの設計図の ？ を、近いものどうしまとめる。まだ埋まっていないもの・持っている人が多いものが上 */
export async function teamGaps(ctx: GCtx) {
  const { g, me } = ctx;
  const out = (await gapClusters(g)).map((gr) => {
    const claims = gr.map((r) => claimOf(g, r.ref)).filter((c) => !!c);
    const taker = claims[0]?.taker ?? null;
    const ansId = claims.find((c) => c.answer)?.answer;
    const ans = ansId ? item(g, ansId) : undefined;
    const holders = [...new Map(gr.map((r) => [r.by, r])).values()];
    return {
      ref: gr[0]!.ref,
      text: gr[0]!.text,
      label: gr[0]!.label,
      holders: holders.map((r) => ({ by: nameOf(r.by), mine: r.by === me, item: r.item, title: r.bpTitle })),
      count: holders.length,
      taker: taker ? nameOf(taker) : null,
      takenByMe: taker === me,
      answer: ans ? { id: ans.id, title: ans.title, by: nameOf(ans.by) } : null,
    };
  });
  return out.sort((a, b) => Number(!!a.answer) - Number(!!b.answer) || b.count - a.count);
}

async function clusterOf(g: GDB, ref: string) {
  const gr = (await gapClusters(g)).find((x) => x.some((r) => r.ref === ref));
  if (!gr) throw new UserError("この ？ は見つかりません。");
  return gr;
}

/** 「私が調べる」（もう一度押すとやめる）。近い ？ をまとめて名乗る */
export async function claimGap(ctx: GCtx, ref: string, on: boolean) {
  const gr = await clusterOf(ctx.g, ref);
  const cur = gr.map((r) => claimOf(ctx.g, r.ref)).find((c) => !!c);
  if (on) {
    if (cur && cur.taker !== ctx.me) throw new UserError(`${nameOf(cur.taker)}が調べています。`);
    const ins = ctx.g.prepare("INSERT INTO gap_claims(ref, taker) VALUES (?, ?) ON CONFLICT(ref) DO UPDATE SET taker = excluded.taker");
    for (const r of gr) ins.run(r.ref, ctx.me);
  } else if (cur?.taker === ctx.me && !cur.answer) for (const r of gr) ctx.g.prepare("DELETE FROM gap_claims WHERE ref = ? AND taker = ? AND answer IS NULL").run(r.ref, ctx.me);
  return { ok: true };
}

/** 調べる人が、自分の個人のデータにノートの下書きを作る（保存すると、チームに出して ？ を埋める） */
export async function writeGap(ctx: GCtx, ref: string): Promise<{ id: number }> {
  const gr = await clusterOf(ctx.g, ref);
  if (claimOf(ctx.g, gr[0]!.ref)?.taker !== ctx.me) throw new UserError("先に「私が調べる」を押してください。");
  const db = ctx.personal(ctx.me);
  const text = gr[0]!.text;
  const nid = createNote(db, ctx.today, {
    title: text,
    parts: [
      { key: "q", kind: "q", label: "", text, x: 40, y: 140, w: 340, fromConv: null },
      { key: "s", kind: "sum", label: "", text: "", x: 40, y: 330, w: 340, fromConv: null },
    ],
    links: [],
  });
  db.prepare("UPDATE notes SET team_for = ? WHERE id = ?").run(`gap:${gr[0]!.ref}`, nid);
  return { id: nid };
}

/**
 * ？ を、チームのノートで埋める：近い ？ をまとめて、持っている全員の問いの設計図（個人のデータ）の ？ を「使える」にする。
 * 中身はノートの「まとめ」。誰のノートで埋まったかを残す。
 */
async function fillGap(ctx: GCtx, ref: string, noteItem: number) {
  const { g } = ctx;
  const n = item(g, noteItem)!;
  const body = JSON.parse(n.body) as NoteBody;
  const sum = body.parts.filter((p) => p.kind === "sum").map((p) => p.text.trim()).filter(Boolean).join("\n") || body.parts.map((p) => p.text).join("\n");
  // 埋める ？：今の、近い ？ のまとまり（あとから出された近い ？ も、まだ埋まっていなければ一緒に埋める）
  const group = ((await gapClusters(g)).find((x) => x.some((r) => r.ref === ref)) ?? [{ ref }]).map((r) => r.ref).filter((r) => r === ref || !claimOf(g, r)?.answer);
  const up = g.prepare("INSERT INTO gap_claims(ref, taker, answer) VALUES (?, ?, ?) ON CONFLICT(ref) DO UPDATE SET answer = excluded.answer");
  for (const r of group) {
    up.run(r, ctx.me, noteItem);
    const [itemId, key] = [Number(r.split(":")[0]), r.slice(r.indexOf(":") + 1)];
    const bpItem = item(g, itemId);
    if (!bpItem) continue;
    const db = ctx.personal(bpItem.by);
    const bp = getNote(db, bpItem.src);
    const p = bp?.parts.find((x) => x.key === key && x.bp && x.bp.state !== "known");
    if (!bp || !p) continue;
    const parts = bp.parts.map((x) =>
      x.key === key ? { ...x, kind: "sum", label: "", text: sum, bp: { state: "known" as const, need: p.bp!.need || p.text, team: { by: nameOf(n.by), item: noteItem } } } : x,
    );
    // 点線（まだ）だった線を実線にする
    const links = bp.links.map((l) => {
      if (l[0] !== key || !l[2]?.dash) return l;
      const { dash: _, ...st } = l[2];
      return (Object.keys(st).length ? [l[0], l[1], st] : [l[0], l[1]]) as typeof l;
    });
    updateNote(db, bp.id, { title: bp.title, template: bp.template, sideConv: bp.sideConv, parts, links });
  }
}

/** 開発用：メンバーの一覧と、今のメンバー */
export function members(me: string) {
  return { me, members: MEMBERS.map((m) => ({ ...m })) };
}
