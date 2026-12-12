import Database from "better-sqlite3";
import { addDays, nowIso } from "./config.js";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { maskPii } from "./convs/pii.js";
import { readTurns } from "./convs/store.js";
import type { DB } from "./db.js";
import { dot, embedder, fromBlob, toBlob } from "./embed.js";
import { LlmError, type Llm } from "./llm/index.js";
import { findConflict, gradeTeamAnswer, makeTeamQuiz } from "./llm/tasks.js";
import { logReaction } from "./log.js";
import { packCircles, spread, UserError } from "./map.js";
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
  `
  -- 決めたこと：設計図の「決めること」が埋まったとき、誰が・いつ・何を根拠に決めたか
  CREATE TABLE decisions (
    id INTEGER PRIMARY KEY,
    item INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,  -- 設計図
    part_key TEXT NOT NULL,
    need TEXT NOT NULL,                -- 決めること
    text TEXT NOT NULL,                -- 決めたこと
    by TEXT NOT NULL,
    day TEXT NOT NULL,
    basis_item INTEGER,                -- 根拠にしたノート（出されていれば共有の番号）
    basis_title TEXT NOT NULL DEFAULT '',
    UNIQUE (item, part_key)
  );
  -- 今週のチーム：確かめた日・？ が埋まった日
  ALTER TABLE conflicts ADD COLUMN judged_day TEXT NOT NULL DEFAULT '';
  ALTER TABLE gap_claims ADD COLUMN day TEXT NOT NULL DEFAULT '';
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
  parts: {
    key: string;
    kind: string;
    name: string;
    text: string;
    bp?: { state: Bp["state"]; need: string; kind?: Bp["kind"]; team?: Bp["team"]; src?: { note: number; title: string } };
  }[];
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
      const bp = p.bp && {
        state: p.bp.state,
        need: p.bp.need ?? p.text,
        ...(p.bp.kind ? { kind: p.bp.kind } : {}),
        ...(p.bp.team ? { team: p.bp.team } : {}),
        ...(p.bp.src ? { src: { note: p.bp.src.note, title: maskPii(p.bp.src.title).text } } : {}),
      };
      return { key: p.key, kind: p.kind, name: kindName(db, p.kind, p.label), text: m.text, ...(bp ? { bp } : {}) };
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
  if (s.kind === "bp") recordDecisions(ctx, id);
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
    .prepare("UPDATE conflicts SET verdict = ?, memo = ?, judged_by = ?, judged_day = ? WHERE id = ?")
    .run(verdict, String(memo ?? "").replace(/\s+/g, " ").trim().slice(0, 200), verdict ? ctx.me : null, verdict ? ctx.today : "", id);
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
  kind?: Bp["kind"];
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
        refs.push({ ref: `${r.id}:${p.key}`, item: r.id, by: r.by, bpTitle: r.title, text: p.bp.need || p.text, label: p.kind === "gap" && p.name !== "？" ? p.name : "", kind: p.bp.kind });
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
      kind: gr[0]!.kind ?? null,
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
  const up = g.prepare("INSERT INTO gap_claims(ref, taker, answer, day) VALUES (?, ?, ?, ?) ON CONFLICT(ref) DO UPDATE SET answer = excluded.answer, day = excluded.day");
  for (const r of group) {
    up.run(r, ctx.me, noteItem, ctx.today);
    const [itemId, key] = [Number(r.split(":")[0]), r.slice(r.indexOf(":") + 1)];
    const bpItem = item(g, itemId);
    if (!bpItem) continue;
    const db = ctx.personal(bpItem.by);
    const bp = getNote(db, bpItem.src);
    const p = bp?.parts.find((x) => x.key === key && x.bp && x.bp.state !== "known");
    if (!bp || !p) continue;
    const need = p.bp!.need || p.text;
    const parts = bp.parts.map((x) =>
      x.key === key ? { ...x, kind: "sum", label: "", text: sum, bp: { state: "known" as const, need, ...(p.bp!.kind ? { kind: p.bp!.kind } : {}), team: { by: nameOf(n.by), item: noteItem } } } : x,
    );
    if (p.bp!.kind === "decide") saveDecision(g, { item: itemId, key, need, text: sum, by: ctx.me, day: ctx.today, basisItem: noteItem, basisTitle: n.title });
    // 点線（まだ）だった線を実線にする
    const links = bp.links.map((l) => {
      if (l[0] !== key || !l[2]?.dash) return l;
      const { dash: _, ...st } = l[2];
      return (Object.keys(st).length ? [l[0], l[1], st] : [l[0], l[1]]) as typeof l;
    });
    updateNote(db, bp.id, { title: bp.title, template: bp.template, sideConv: bp.sideConv, parts, links });
  }
}

/* ───────── 決めたこと ───────── */

const idOfName = (name: string) => MEMBERS.find((m) => m.name === name)?.id;

function saveDecision(g: GDB, d: { item: number; key: string; need: string; text: string; by: string; day: string; basisItem: number | null; basisTitle: string }) {
  // 決めた日は、決めたことが変わったときだけ新しくする
  g.prepare(
    `INSERT INTO decisions(item, part_key, need, text, by, day, basis_item, basis_title) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(item, part_key) DO UPDATE SET day = CASE WHEN decisions.text != excluded.text THEN excluded.day ELSE decisions.day END,
       need = excluded.need, text = excluded.text, by = excluded.by, basis_item = excluded.basis_item, basis_title = excluded.basis_title`,
  ).run(d.item, d.key, d.need, d.text, d.by, d.day, d.basisItem, d.basisTitle);
}

/** 出された設計図の「決めること」のうち、使えるになっているものを記録する（自分のノートで埋めたもの・チームのノートで埋まったもの） */
function recordDecisions(ctx: GCtx, id: number) {
  const r = item(ctx.g, id)!;
  for (const p of (JSON.parse(r.body) as NoteBody).parts) {
    const b = p.bp;
    if (!b || b.kind !== "decide" || b.state !== "known") continue;
    const basis = b.team
      ? { item: b.team.item, title: item(ctx.g, b.team.item)?.title ?? "", by: idOfName(b.team.by) ?? r.by }
      : b.src
        ? {
            item: (ctx.g.prepare("SELECT id FROM items WHERE by = ? AND kind = 'note' AND src = ?").get(r.by, b.src.note) as { id: number } | undefined)?.id ?? null,
            title: b.src.title,
            by: r.by,
          }
        : { item: null, title: "", by: r.by };
    saveDecision(ctx.g, { item: id, key: p.key, need: b.need, text: p.text, by: basis.by, day: ctx.today, basisItem: basis.item, basisTitle: basis.title });
  }
}

export function decisionList(ctx: GCtx, since = "") {
  const rows = ctx.g
    .prepare("SELECT d.*, i.title q FROM decisions d JOIN items i ON i.id = d.item WHERE d.day >= ? ORDER BY d.day DESC, d.id DESC")
    .all(since) as { id: number; item: number; q: string; need: string; text: string; by: string; day: string; basis_item: number | null; basis_title: string }[];
  return rows.map((d) => ({
    id: d.id,
    bp: { id: d.item, title: d.q },
    need: d.need,
    text: d.text,
    by: nameOf(d.by),
    day: d.day,
    basis: d.basis_item || d.basis_title ? { id: d.basis_item, title: d.basis_title } : null,
  }));
}

/* ───────── 共有の地図・はじめての人へ ───────── */

/** 出されたものを、近いものどうしまとめる（古いものから。まとまりの最初のものと近ければ入る） */
function topics(rows: ItemRow[]) {
  const th = embedder().th.related;
  const out: ItemRow[][] = [];
  for (const r of [...rows].sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : a.id - b.id))) {
    const v = r.emb ? fromBlob(r.emb)! : null;
    const hit = v && out.find((t) => t[0]!.emb && dot(fromBlob(t[0]!.emb)!, v) >= th);
    if (hit) hit.push(r);
    else out.push([r]);
  }
  return out;
}

/** 共有の地図：みんなが出したものを、近いものどうしの円に並べる。何人が出しているかで重なりが分かる */
export function teamMap(ctx: GCtx) {
  const rows = ctx.g.prepare("SELECT * FROM items").all() as ItemRow[];
  const clusters = topics(rows)
    .map((t, i) => ({
      id: i + 1,
      name: t[0]!.title,
      members: [...new Set(t.map((r) => r.by))].sort().map(nameOf),
      items: t.map((r) => ({ id: r.id, kind: r.kind, by: nameOf(r.by), title: r.title, day: r.day, mine: r.by === ctx.me })),
    }))
    .sort((a, b) => b.members.length - a.members.length || b.items.length - a.items.length);
  const links = [
    ...rows.filter((r) => r.answer).map((r) => ({ a: r.answer!, b: r.id, type: "answer" as const })),
    ...(ctx.g.prepare("SELECT a, b FROM conflicts WHERE verdict = ''").all() as { a: number; b: number }[]).map((c) => ({ ...c, type: "conflict" as const })),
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
  // 円の上には名前と人が2行あるので、点は少し下に寄せて広げる
  spread(nodes, circles.map((c) => ({ ...c, cy: c.cy + 30, r: c.r - 30 })), new Set());
  const members = new Map(clusters.map((c) => [c.id, c.members]));
  const count = (k: string) => rows.filter((r) => r.kind === k).length;
  return {
    themes: circles.map((c) => ({ ...c, members: members.get(c.id)! })),
    nodes,
    rels: links.map((l) => ({ a: `g${l.a}`, b: `g${l.b}`, kind: l.type })),
    counts: { notes: count("note"), convs: count("conv"), bps: count("bp") },
  };
}

/** はじめての人へ：チームのノートを読む順番（近いものどうしのまとまりごとに、古いものから。人が多く出しているまとまりが先） */
export function newcomerPath(ctx: GCtx) {
  const rows = ctx.g.prepare("SELECT * FROM items WHERE kind = 'note'").all() as ItemRow[];
  const answered = new Map(
    (ctx.g.prepare("SELECT id, title, answer FROM items WHERE answer IS NOT NULL").all() as { id: number; title: string; answer: number }[]).map((r) => [r.answer, r.title]),
  );
  let n = 0;
  return topics(rows)
    .sort((a, b) => new Set(b.map((r) => r.by)).size - new Set(a.map((r) => r.by)).size || b.length - a.length)
    .map((t) => ({
      name: t[0]!.title,
      notes: t.map((r) => ({ no: ++n, id: r.id, title: r.title, by: nameOf(r.by), day: r.day, about: answered.get(r.id) ?? null })),
    }));
}

/* ───────── チームのノートでテスト（結果は本人の個人のデータにだけ置く） ───────── */

type Verdict = "ok" | "part" | "no";
interface TPoint {
  point: string;
  quote: string;
  item: { id: number; title: string; by: string };
}

/** ノート（共有の番号）から問いを作る。ids がなければ「はじめての人へ」の順の初めのノート */
export async function startTeamQuiz(ctx: GCtx, ids: number[] | null): Promise<{ id: number }> {
  const list = ids?.length ? ids : newcomerPath(ctx).flatMap((t) => t.notes.map((n) => n.id));
  const notes = list
    .map((id) => item(ctx.g, id))
    .filter((r): r is ItemRow => !!r && r.kind === "note")
    .slice(0, 8);
  if (!notes.length) throw new UserError("チームのノートがまだありません。");
  const { items } = await ctx.llm.run(makeTeamQuiz, { notes: notes.map((r) => ({ id: r.id, title: r.title, text: r.text.slice(0, 3000) })) });
  const ok = new Set(notes.map((r) => r.id));
  const qs = items.map((q) => ({ ...q, notes: q.notes.filter((n) => ok.has(n)) })).filter((q) => q.notes.length);
  if (!qs.length) throw new UserError("問いを作れませんでした。もう一度お試しください。");
  const db = ctx.personal(ctx.me);
  const title = ids?.length === 1 ? notes[0]!.title : "はじめての人へ";
  return {
    id: db.transaction(() => {
      const qid = Number(db.prepare("INSERT INTO team_quizzes(title, day, created_at) VALUES (?, ?, ?)").run(title, ctx.today, nowIso()).lastInsertRowid);
      qs.forEach((q, i) => db.prepare("INSERT INTO team_quiz_items(quiz_id, idx, question, items) VALUES (?, ?, ?, ?)").run(qid, i, q.question, JSON.stringify(q.notes)));
      return qid;
    })(),
  };
}

interface TItemRow {
  id: number;
  quiz_id: number;
  question: string;
  items: string;
  answer: string | null;
  verdict: string;
  result: string;
}
const tItemOut = (r: TItemRow) => ({
  id: r.id,
  question: r.question,
  answer: r.answer,
  verdict: (r.verdict || null) as Verdict | null,
  result: r.result ? (JSON.parse(r.result) as { said: string[]; missing: TPoint[]; wrong: TPoint[] }) : null,
});

function tScore(db: DB, quizId: number) {
  const rows = db.prepare("SELECT verdict FROM team_quiz_items WHERE quiz_id = ? AND answer IS NOT NULL").all(quizId) as { verdict: Verdict }[];
  const total = (db.prepare("SELECT COUNT(*) n FROM team_quiz_items WHERE quiz_id = ?").get(quizId) as { n: number }).n;
  return { ok: rows.filter((r) => r.verdict === "ok").length, done: rows.length, total };
}

/** 自分のテスト（本人だけ） */
export function myTeamQuizzes(ctx: GCtx) {
  const db = ctx.personal(ctx.me);
  return (db.prepare("SELECT id, title, day FROM team_quizzes ORDER BY id DESC LIMIT 20").all() as { id: number; title: string; day: string }[]).map((q) => ({
    ...q,
    ...tScore(db, q.id),
  }));
}

export function getTeamQuiz(ctx: GCtx, id: number) {
  const db = ctx.personal(ctx.me);
  const q = db.prepare("SELECT id, title, day FROM team_quizzes WHERE id = ?").get(id) as { id: number; title: string; day: string } | undefined;
  if (!q) throw new UserError("テストが見つかりません。");
  const items = (db.prepare("SELECT * FROM team_quiz_items WHERE quiz_id = ? ORDER BY idx").all(id) as TItemRow[]).map(tItemOut);
  return { ...q, items, score: tScore(db, id) };
}

/** 答えを、元にしたチームのノートだけを根拠に確かめる。根拠の文は、本当にあるものだけを残す */
export async function answerTeamItem(ctx: GCtx, itemId: number, answer: string) {
  const db = ctx.personal(ctx.me);
  const r = db.prepare("SELECT * FROM team_quiz_items WHERE id = ?").get(itemId) as TItemRow | undefined;
  if (!r) throw new UserError("問いが見つかりません。");
  const text = answer.trim().slice(0, 2000);
  const src = (JSON.parse(r.items) as number[]).map((id) => item(ctx.g, id)).filter((x): x is ItemRow => !!x);
  if (!src.length) throw new UserError("元にしたノートが見つかりません。");
  const out = await ctx.llm.run(gradeTeamAnswer, { question: r.question, answer: text, sources: src.map((s) => ({ id: s.id, text: s.text })) });
  const byId = new Map(src.map((s) => [s.id, s]));
  const real = (xs: { point: string; src: number; quote: string }[]): TPoint[] =>
    xs
      .filter((x) => byId.has(x.src) && x.quote && norm(byId.get(x.src)!.text).includes(norm(x.quote)))
      .map((x) => {
        const s = byId.get(x.src)!;
        return { point: x.point, quote: x.quote.slice(0, 300), item: { id: s.id, title: s.title, by: nameOf(s.by) } };
      });
  const result = { said: text ? out.said : [], missing: real(out.missing), wrong: real(out.wrong) };
  db.prepare("UPDATE team_quiz_items SET answer = ?, verdict = ?, result = ? WHERE id = ?").run(text, text ? out.verdict : "no", JSON.stringify(result), itemId);
  return tItemOut(db.prepare("SELECT * FROM team_quiz_items WHERE id = ?").get(itemId) as TItemRow);
}

/* ───────── 今週のチーム（数と一覧だけ。人どうしは比べない） ───────── */

export function teamWeek(ctx: GCtx) {
  const d = new Date(`${ctx.today}T00:00:00Z`);
  const start = addDays(ctx.today, -((d.getUTCDay() + 6) % 7));
  const { g } = ctx;
  const n = (sql: string, ...a: unknown[]) => (g.prepare(sql).get(...a) as { n: number }).n;
  const shared = g.prepare("SELECT * FROM items WHERE day >= ? ORDER BY day DESC, id DESC").all(start) as ItemRow[];
  return {
    start,
    counts: {
      conv: shared.filter((r) => r.kind === "conv").length,
      note: shared.filter((r) => r.kind === "note").length,
      bp: shared.filter((r) => r.kind === "bp").length,
      answered: n("SELECT COUNT(*) n FROM items c JOIN items a ON a.id = c.answer WHERE a.day >= ?", start),
      gaps: n("SELECT COUNT(DISTINCT answer) n FROM gap_claims WHERE answer IS NOT NULL AND day >= ?", start),
      conflicts: n("SELECT COUNT(*) n FROM conflicts WHERE day >= ?", start),
      judged: n("SELECT COUNT(*) n FROM conflicts WHERE judged_day >= ? AND verdict != ''", start),
      decisions: n("SELECT COUNT(*) n FROM decisions WHERE day >= ?", start),
    },
    items: shared.map((r) => ({ id: r.id, kind: r.kind, by: nameOf(r.by), title: r.title, day: r.day })),
    decisions: decisionList(ctx, start),
  };
}

/** 開発用：メンバーの一覧と、今のメンバー */
export function members(me: string) {
  return { me, members: MEMBERS.map((m) => ({ ...m })) };
}
