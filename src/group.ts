import Database from "better-sqlite3";
import { AsyncLocalStorage } from "node:async_hooks";
import { addDays, nowIso } from "./config.js";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { maskPii } from "./convs/pii.js";
import { readTurns } from "./convs/store.js";
import type { DB } from "./db.js";
import { dot, embedder, fromBlob, toBlob } from "./embed.js";
import type { Llm } from "./llm/index.js";
import { gradeTeamAnswer, makeTeamQuiz } from "./llm/tasks.js";
import { logReaction } from "./log.js";
import { packCircles, spread, UserError } from "./map.js";
import { BLUEPRINT, createNote, deleteNote, getNote, kindName, updateNote, type Bp } from "./notes.js";

/**
 * グループ（プロジェクト）：メンバーが、自分の聞いたこと・ノート・問いの設計図から選んだものだけを「出す」。
 * 出したものは、出した人の個人のデータとは別の、プロジェクトのデータに写しを置く（個人情報は伏せてから）。
 * プロジェクトごとにデータ（地図）を分ける。プロジェクトの一覧は別のデータに置く。
 *   - 共有の棚：出されたもの。カテゴリ（地図の円と同じまとまり）ごとに、新しい順。「私がまとめる」
 *   - もう誰かが聞いています：出したとき、ほかの人が出した近いものを知らせる（埋め込みの近さだけ）
 *   - チームの ？：みんなの問いの設計図の ？ を集める。「私が調べる」と名乗った人のノートで、全員の ？ が埋まる
 * ログインして使う（src/auth.ts）。試しのデータ（npm run demo）では、メンバー（A・B・C さん）を画面で切り替える。
 */

export type GDB = Database.Database;

/** ログインせずに使うときのメンバー（試しのデータ・試験用） */
export const MEMBERS = [
  { id: "a", name: "Aさん" },
  { id: "b", name: "Bさん" },
  { id: "c", name: "Cさん" },
] as const;
export const isMember = (v: unknown): v is string => MEMBERS.some((m) => m.id === v);
/** ログインして使うとき：メンバーの名前の引き方（サーバーがリクエストごとに渡す） */
export const names = new AsyncLocalStorage<(id: string) => string | undefined>();
const nameOf = (id: string | null | undefined) => (id ? names.getStore()?.(id) : undefined) ?? MEMBERS.find((m) => m.id === id)?.name ?? "";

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
  -- 食い違い（いまは使っていない）：a と b の結論が逆。verdict は確かめた結果（a・b・both。まだなら空）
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
  -- 決めたこと（今は使っていない。前の版のデータのため表だけ残す）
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
  `
  -- 関連：出されたもの a を、ほかの人が出したもの b につける（kind：add＝補足／against＝反対／ask＝質問）
  CREATE TABLE rels (
    id INTEGER PRIMARY KEY,
    a INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    b INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    by TEXT NOT NULL,
    day TEXT NOT NULL,
    UNIQUE (a, b)
  );
  -- 自分あて：まとめ始めた日・調べ始めた日
  ALTER TABLE items ADD COLUMN taken_day TEXT NOT NULL DEFAULT '';
  ALTER TABLE gap_claims ADD COLUMN claimed_day TEXT NOT NULL DEFAULT '';
  `,
];

function openWith(file: string, migrations: string[]): GDB {
  if (file !== ":memory:") mkdirSync(path.dirname(file), { recursive: true });
  const g = new Database(file);
  g.pragma("journal_mode = WAL");
  g.pragma("foreign_keys = ON");
  const version = g.pragma("user_version", { simple: true }) as number;
  for (let v = version; v < migrations.length; v++)
    g.transaction(() => {
      g.exec(migrations[v]!);
      g.pragma(`user_version = ${v + 1}`);
    })();
  return g;
}

/** 1つのプロジェクトのデータ */
export const openGroupDb = (file: string): GDB => openWith(file, MIGRATIONS);

/* ───────── プロジェクトの一覧 ───────── */

const PROJECT_MIGRATIONS = [
  `
  CREATE TABLE projects (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  `,
  `
  -- ログイン：使う人（member は個人のデータの名前。最初の人は "a"＝前からのデータ）
  CREATE TABLE users (
    id INTEGER PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    pass_hash TEXT NOT NULL,
    member TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL
  );
  -- ログインしている印（クッキーの中身そのものは置かず、ハッシュだけ）
  CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires TEXT NOT NULL
  );
  -- プロジェクトに入っている人
  CREATE TABLE project_members (
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (project_id, user_id)
  );
  -- 招待リンク（プロジェクトごとに1つ。作り直すと前のリンクは使えなくなる）
  CREATE TABLE invites (
    project_id INTEGER PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
    token TEXT NOT NULL UNIQUE,
    created_by INTEGER NOT NULL,
    created_at TEXT NOT NULL
  );
  -- ブラウザの拡張の鍵（1人1つ。ハッシュだけ置く）
  CREATE TABLE api_tokens (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL
  );
  `,
];

export const openProjectsDb = (file: string): GDB => openWith(file, PROJECT_MIGRATIONS);

export function listProjects(p: GDB) {
  return p.prepare("SELECT id, name FROM projects ORDER BY id").all() as { id: number; name: string }[];
}

export function createProject(p: GDB, name: unknown): { id: number } {
  const n = String(name ?? "").replace(/\s+/g, " ").trim();
  if (!n) throw new UserError("名前を入れてください。");
  if (n.length > 40) throw new UserError("名前は40文字までにしてください。");
  return { id: Number(p.prepare("INSERT INTO projects(name, created_at) VALUES (?, ?)").run(n, nowIso()).lastInsertRowid) };
}

/** プロジェクトが1つもなければ、1つ作る */
export function ensureProject(p: GDB, name = "最初のプロジェクト") {
  if (!listProjects(p).length) createProject(p, name);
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
  taken_day: string;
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
 * 出したあと、ほかの人が出した近いもの（もう誰かが聞いています）を返す。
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
  return { id, near, project: ctx.pid };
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

/* ───────── 共有の棚 ───────── */

/** つけられた補足・反対・質問の数 */
function relCounts(g: GDB, id: number) {
  const out: Record<RelKind, number> = { add: 0, against: 0, ask: 0 };
  for (const r of g.prepare("SELECT kind, COUNT(*) n FROM rels WHERE b = ? GROUP BY kind").all(id) as { kind: RelKind; n: number }[]) if (r.kind in out) out[r.kind] = r.n;
  return out;
}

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
    rels: relCounts(g, r.id),
  };
}

/** 新しい順（日が同じなら、あとから出したもの） */
const newer = (a: { day: string; id: number }, b: { day: string; id: number }) => (a.day < b.day ? 1 : a.day > b.day ? -1 : b.id - a.id);

/** 出されたもの。カテゴリ（地図の円と同じまとまり）ごとに、カテゴリの中は新しい順。新しいものがあるカテゴリが上 */
export async function shelf(ctx: GCtx) {
  const rows = ctx.g.prepare("SELECT * FROM items").all() as ItemRow[];
  return (await categories(rows))
    .map((c) => ({ name: c.name, rows: [...c.rows].sort(newer) }))
    .sort((a, b) => newer(a.rows[0]!, b.rows[0]!))
    .map((c) => ({ name: c.name, items: c.rows.map((r) => rowView(ctx.g, ctx.me, r)) }));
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
    answers: target ? { id: target.id, title: target.title, by: nameOf(target.by) } : null,
    links: relsOf(ctx, id),
  };
}

/** 「私がまとめる」（聞いたこと）。もう一度押すとやめる */
export function take(ctx: GCtx, id: number, on: boolean) {
  const r = item(ctx.g, id);
  if (!r || r.kind !== "conv") throw new UserError("聞いたことが見つかりません。");
  if (on) {
    if (r.taker && r.taker !== ctx.me) throw new UserError(`${nameOf(r.taker)}がまとめています。`);
    ctx.g.prepare("UPDATE items SET taker = ?, taken_day = ? WHERE id = ?").run(ctx.me, ctx.today, id);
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
  db.prepare("UPDATE notes SET team_for = ? WHERE id = ?").run(`p${ctx.pid}/item:${id}`, nid);
  return { id: nid };
}

/** チームのために書いたノートを保存したとき：チームに出して、聞いたこと・？ の答えにする（ctx は、そのノートの印のプロジェクト） */
export async function shareTeamNote(ctx: GCtx, noteId: number) {
  const n = getNote(ctx.personal(ctx.me), noteId);
  if (!n?.teamFor) return null;
  // 補足・反対・質問のノートは、元のものの写し（key "c"）のほかに何か書いてあれば出す。ほかは「まとめ」が要る
  // 「書いて出す」のノートは、何か書いてあれば出す
  const ref = refOfTeamFor(n.teamFor);
  const free = ref === "new" || ref.startsWith("rel:");
  const ok = ref === "new" ? n.parts.some((p) => p.text.trim()) : free ? n.parts.some((p) => p.key !== "c" && p.text.trim()) : n.parts.some((p) => p.kind === "sum" && p.text.trim());
  if (!ok) return { shared: false, project: ctx.pid, need: free ? "中身" : "まとめ" };
  const r = await share(ctx, "note", noteId, ref === "new" ? {} : { forRef: ref });
  return { shared: true, item: r.id, project: ctx.pid };
}

async function answerRef(ctx: GCtx, ref: string, noteItem: number) {
  if (ref.startsWith("item:")) {
    ctx.g.prepare("UPDATE items SET answer = ? WHERE id = ? AND kind = 'conv'").run(noteItem, Number(ref.slice(5)));
    logReaction(ctx.personal(ctx.me), { stype: "team-answer", target: ref, reaction: "answered", method: "user" });
  } else if (ref.startsWith("gap:")) await fillGap(ctx, ref.slice(4), noteItem);
  else if (ref.startsWith("rel:")) {
    const [, kind, b] = ref.split(":");
    relate(ctx, noteItem, Number(b), kind);
  }
}

/* ───────── 関連：補足・反対・質問 ───────── */

export const REL_KINDS = { add: "補足", against: "反対", ask: "質問" } as const;
export type RelKind = keyof typeof REL_KINDS;
const relKindOf = (v: unknown): RelKind => {
  if (typeof v === "string" && Object.hasOwn(REL_KINDS, v)) return v as RelKind;
  throw new UserError("補足・反対・質問から選んでください。");
};

/** 補足・反対・質問をつけられる、ほかの人が出したもの */
function othersItem(ctx: GCtx, id: number) {
  const b = item(ctx.g, id);
  if (!b) throw new UserError("見つかりません。");
  if (b.by === ctx.me) throw new UserError("自分が出したものには、つけられません。");
  return b;
}

/** 自分が出したもの a を、ほかの人が出したもの b につなぐ（つなぎ直すと種類を変える） */
export function relate(ctx: GCtx, a: number, b: number, kind: unknown) {
  const k = relKindOf(kind);
  othersItem(ctx, b);
  const x = item(ctx.g, a);
  if (!x || x.by !== ctx.me) throw new UserError("自分が出したものから選んでください。");
  ctx.g
    .prepare("INSERT INTO rels(a, b, kind, by, day) VALUES (?, ?, ?, ?, ?) ON CONFLICT(a, b) DO UPDATE SET kind = excluded.kind")
    .run(a, b, k, ctx.me, ctx.today);
  return { ok: true };
}

/** つないだ人だけが外せる */
export function unrelate(ctx: GCtx, relId: number) {
  const rel = ctx.g.prepare("SELECT a, b, kind FROM rels WHERE id = ? AND by = ?").get(relId, ctx.me) as { a: number; b: number; kind: string } | undefined;
  if (!rel) throw new UserError("外せませんでした。");
  ctx.g.prepare("DELETE FROM rels WHERE id = ?").run(relId);
  // 「新しく書く」で書いたノートなら、その印も消す（保存し直しても、またつながらないように）
  const a = item(ctx.g, rel.a);
  if (a?.for_ref === `rel:${rel.kind}:${rel.b}`) {
    ctx.g.prepare("UPDATE items SET for_ref = '' WHERE id = ?").run(a.id);
    if (a.kind !== "conv") ctx.personal(a.by).prepare("UPDATE notes SET team_for = '' WHERE id = ? AND team_for = ?").run(a.src, `p${ctx.pid}/rel:${rel.kind}:${rel.b}`);
  }
  return { ok: true };
}

/** 中身の画面に出す関連：つけられたもの（in）と、これがつけているもの（out） */
function relsOf(ctx: GCtx, id: number) {
  const rows = ctx.g.prepare("SELECT * FROM rels WHERE a = ? OR b = ? ORDER BY day DESC, id DESC").all(id, id) as { id: number; a: number; b: number; kind: RelKind; by: string; day: string }[];
  return rows.flatMap((r) => {
    const other = item(ctx.g, r.a === id ? r.b : r.a);
    if (!other) return [];
    return [{ id: r.id, dir: r.b === id ? ("in" as const) : ("out" as const), kind: r.kind, day: r.day, mine: r.by === ctx.me, item: { id: other.id, kind: other.kind, title: other.title, by: nameOf(other.by) } }];
  });
}

/** 「出したものから選ぶ」の候補：自分が出したもの（まだつないでいないもの）。近いものが上 */
export function relCandidates(ctx: GCtx, b: number) {
  const target = othersItem(ctx, b);
  const v = target.emb ? fromBlob(target.emb) : null;
  return (ctx.g.prepare("SELECT * FROM items WHERE by = ? AND id NOT IN (SELECT a FROM rels WHERE b = ?)").all(ctx.me, b) as ItemRow[])
    .map((r) => ({ r, s: v && r.emb ? dot(v, fromBlob(r.emb)!) : 0 }))
    .sort((x, y) => y.s - x.s || newer(x.r, y.r))
    .slice(0, 20)
    .map(({ r }) => ({ id: r.id, kind: r.kind, title: r.title, day: r.day }));
}

/** 「新しく書く」：自分の個人のデータにノートの下書きを作る（保存すると、チームに出して b につながる） */
export function writeRel(ctx: GCtx, b: number, kind: unknown): { id: number } {
  const k = relKindOf(kind);
  const t = othersItem(ctx, b);
  const body = JSON.parse(t.body) as ConvBody | NoteBody;
  const excerpt =
    "turns" in body
      ? (body.turns.find((x) => x.role === "ai")?.text ?? "")
      : (body.parts.find((p) => p.kind === "sum" && p.text.trim()) ?? body.parts.find((p) => p.text.trim()))?.text ?? "";
  const db = ctx.personal(ctx.me);
  dropEmptyDrafts(db);
  const nid = createNote(db, ctx.today, {
    title: `${t.title}への${REL_KINDS[k]}`,
    parts: [
      // 元のもの（ほかの人のもの）は、初めだけを写しておく
      { key: "c", kind: "none", label: `${nameOf(t.by)}の${t.kind === "conv" ? "聞いたこと" : t.kind === "bp" ? "設計図" : "ノート"}`, text: `${t.title}\n${excerpt}`.slice(0, 400), x: 40, y: 140, w: 340, fromConv: null },
      { key: "s", kind: k === "ask" ? "q" : "sum", label: REL_KINDS[k], text: "", x: 420, y: 140, w: 340, fromConv: null },
    ],
    links: [["c", "s", { dir: "<" }]],
  });
  db.prepare("UPDATE notes SET team_for = ? WHERE id = ?").run(`p${ctx.pid}/rel:${k}:${b}`, nid);
  return { id: nid };
}

/**
 * 「書いて出す」「新しく書く」で作ったまま、何も書かずに離れたノートを消す（空の下書きを残さない）。
 * 元のものの写し（key "c"）と、はじめから入れてある題は、書いたうちに数えない。保存したものは消さない。
 */
export function dropEmptyDraft(db: DB, id: number): boolean {
  const n = getNote(db, id);
  if (!n || n.status === "saved" || !n.teamFor) return false;
  const ref = refOfTeamFor(n.teamFor);
  if (ref !== "new" && !ref.startsWith("rel:")) return false;
  if (n.parts.some((p) => p.key !== "c" && p.text.trim())) return false;
  if (ref === "new" && n.title.trim()) return false;
  deleteNote(db, id);
  return true;
}
const dropEmptyDrafts = (db: DB) => {
  for (const r of db.prepare("SELECT id FROM notes WHERE status != 'saved' AND team_for != ''").all() as { id: number }[]) dropEmptyDraft(db, r.id);
};

/** 「書いて出す」：自分の個人のデータに白紙のノートを作る（保存すると、このプロジェクトに出る） */
export function writeNew(ctx: GCtx): { id: number } {
  const db = ctx.personal(ctx.me);
  dropEmptyDrafts(db);
  const nid = createNote(db, ctx.today, { parts: [{ key: "s", kind: "sum", label: "", text: "", x: 40, y: 140, w: 340, fromConv: null }], links: [] });
  db.prepare("UPDATE notes SET team_for = ? WHERE id = ?").run(`p${ctx.pid}/new`, nid);
  return { id: nid };
}

/* ───────── 個人とつなぐ：出したものの印・自分あて ───────── */

/** 自分が出したもの（個人の聞いたこと・ノートの番号ごと）。まとめた人と、つけられた数 */
export function myShares(ctx: GCtx, projectName: string) {
  return (ctx.g.prepare("SELECT * FROM items WHERE by = ?").all(ctx.me) as ItemRow[]).map((r) => {
    const ans = r.answer ? item(ctx.g, r.answer) : undefined;
    return {
      kind: r.kind === "conv" ? ("conv" as const) : ("note" as const),
      src: r.src,
      item: r.id,
      project: ctx.pid,
      projectName,
      answeredBy: ans && ans.by !== ctx.me ? nameOf(ans.by) : null,
      rels: relCounts(ctx.g, r.id),
    };
  });
}

/** ？ の部品の文（設計図の写しから） */
function gapText(g: GDB, ref: string) {
  const it = item(g, Number(ref.split(":")[0]));
  const key = ref.slice(ref.indexOf(":") + 1);
  const p = it && (JSON.parse(it.body) as NoteBody).parts.find((x) => x.key === key);
  return { it, text: p ? p.bp?.need || p.text : "" };
}

/** 自分あて：自分が出したものに、ほかの人がしたこと（まとめた・まとめ始めた・？ を埋めた・調べ始めた・補足などをつけた） */
export function forMe(ctx: GCtx, projectName: string) {
  const { g, me } = ctx;
  type Ev = { key: string; day: string; who: string; text: string; item: number; project: number; projectName: string };
  const out: Ev[] = [];
  const add = (e: Omit<Ev, "project" | "projectName">) => out.push({ ...e, project: ctx.pid, projectName });
  for (const r of g.prepare("SELECT * FROM items WHERE by = ? AND kind = 'conv' AND taker IS NOT NULL AND taker != ?").all(me, me) as ItemRow[]) {
    const ans = r.answer ? item(g, r.answer) : undefined;
    if (ans) add({ key: `ans:${ctx.pid}:${r.id}`, day: ans.day, who: nameOf(ans.by), text: `「${r.title}」をまとめました`, item: ans.id });
    else add({ key: `take:${ctx.pid}:${r.id}:${r.taker}`, day: r.taken_day, who: nameOf(r.taker), text: `「${r.title}」をまとめ始めました`, item: r.id });
  }
  for (const c of g.prepare("SELECT ref, taker, answer, day, claimed_day FROM gap_claims WHERE taker != ?").all(me) as { ref: string; taker: string; answer: number | null; day: string; claimed_day: string }[]) {
    const { it, text } = gapText(g, c.ref);
    if (!it || it.by !== me) continue;
    const ans = c.answer ? item(g, c.answer) : undefined;
    if (ans) add({ key: `gap:${ctx.pid}:${c.ref}`, day: c.day, who: nameOf(ans.by), text: `「${text}」をノートで埋めました`, item: ans.id });
    else add({ key: `claim:${ctx.pid}:${c.ref}:${c.taker}`, day: c.claimed_day, who: nameOf(c.taker), text: `「${text}」を調べ始めました`, item: it.id });
  }
  for (const r of g.prepare("SELECT r.id, r.a, r.kind, r.by, r.day, i.title FROM rels r JOIN items i ON i.id = r.b WHERE i.by = ? AND r.by != ?").all(me, me) as { id: number; a: number; kind: RelKind; by: string; day: string; title: string }[])
    add({ key: `rel:${ctx.pid}:${r.id}`, day: r.day, who: nameOf(r.by), text: `「${r.title}」に${REL_KINDS[r.kind] ?? "補足"}をつけました`, item: r.a });
  return out;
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
  day: string;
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
      // まだの ？ と、チームのノートで埋まった ？（チームの？ に「埋まった」として残す）
      if (p.bp && (p.bp.state !== "known" || p.bp.team))
        refs.push({ ref: `${r.id}:${p.key}`, item: r.id, by: r.by, bpTitle: r.title, text: p.bp.need || p.text, label: p.kind === "gap" && p.name !== "？" ? p.name : "", kind: p.bp.kind, day: r.day });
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

/** みんなの設計図の ？ を、近いものどうしまとめる。設計図のカテゴリごとに、カテゴリの中は新しい順 */
export async function teamGaps(ctx: GCtx) {
  const { g, me } = ctx;
  const cats = await categories(g.prepare("SELECT * FROM items").all() as ItemRow[]);
  const catOf = new Map(cats.flatMap((c) => c.rows.map((r) => [r.id, c] as const)));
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
      // 並べるため：いちばん新しい設計図の日と番号、カテゴリ
      day: gr.reduce((d, r) => (r.day > d ? r.day : d), ""),
      id: Math.max(...gr.map((r) => r.item)),
      cat: catOf.get(gr[0]!.item),
    };
  });
  const byCat = new Map<number, { name: string; items: typeof out }>();
  for (const x of out) {
    const k = x.cat?.id ?? 0;
    if (!byCat.has(k)) byCat.set(k, { name: x.cat?.name ?? "", items: [] });
    byCat.get(k)!.items.push(x);
  }
  return [...byCat.values()]
    .map((c) => ({ name: c.name, items: [...c.items].sort(newer) }))
    .sort((a, b) => newer(a.items[0]!, b.items[0]!))
    .map((c) => ({ name: c.name, items: c.items.map(({ cat: _c, id: _i, ...x }) => x) }));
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
    const ins = ctx.g.prepare("INSERT INTO gap_claims(ref, taker, claimed_day) VALUES (?, ?, ?) ON CONFLICT(ref) DO UPDATE SET taker = excluded.taker, claimed_day = excluded.claimed_day");
    for (const r of gr) ins.run(r.ref, ctx.me, ctx.today);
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
  db.prepare("UPDATE notes SET team_for = ? WHERE id = ?").run(`p${ctx.pid}/gap:${gr[0]!.ref}`, nid);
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
    // 点線（まだ）だった線を実線にする
    const links = bp.links.map((l) => {
      if (l[0] !== key || !l[2]?.dash) return l;
      const { dash: _, ...st } = l[2];
      return (Object.keys(st).length ? [l[0], l[1], st] : [l[0], l[1]]) as typeof l;
    });
    updateNote(db, bp.id, { title: bp.title, template: bp.template, sideConv: bp.sideConv, parts, links });
    // 出してある写しの同じ部品にも、埋まった中身を入れる（共有の棚から開いた設計図に出る）。部品の名前（決めること など）と、ほかの部品は出したときのまま
    const shared = JSON.parse(bpItem.body) as NoteBody;
    const team = { by: nameOf(n.by), item: noteItem };
    shared.parts = shared.parts.map((x) => (x.key === key && x.bp ? { ...x, text: sum, bp: { ...x.bp, state: "known" as const, team } } : x));
    g.prepare("UPDATE items SET body = ? WHERE id = ?").run(JSON.stringify(shared), itemId);
  }
}

/* ───────── 共有の地図 ───────── */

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

/**
 * カテゴリ：地図の円と同じまとまり（聞いたこと・ノート）。設計図は、問いがいちばん近いまとまりに入れる（近いものがなければ、それだけで1つ）。
 * 設計図の本文は ？ の決まった言い回しが多く、どれも似てしまうので、問い（題）どうしで比べる。id は地図の円の番号と同じ。
 */
async function categories(rows: ItemRow[]) {
  const th = embedder().th.related;
  const out = topics(rows.filter((r) => r.kind !== "bp")).map((t, i) => ({ id: i + 1, name: t[0]!.title, rows: [...t] }));
  const bps = rows.filter((r) => r.kind === "bp").sort((x, y) => -newer(x, y));
  const v = await embAll([...out.map((c) => c.name), ...bps.map((b) => b.title)]);
  for (const b of bps) {
    let best: (typeof out)[number] | undefined;
    let bs = th;
    for (const c of out) {
      const s = dot(v(c.name), v(b.title));
      if (s >= bs) [best, bs] = [c, s];
    }
    if (best) best.rows.push(b);
    else out.push({ id: out.length + 1, name: b.title, rows: [b] });
  }
  return out;
}

/** 共有の地図：みんなが出した聞いたことやノートを、近いものどうしの円に並べる（設計図は「チームの？」と共有の棚で見る） */
export function teamMap(ctx: GCtx) {
  const rows = ctx.g.prepare("SELECT * FROM items WHERE kind != 'bp'").all() as ItemRow[];
  const ids = new Set(rows.map((r) => r.id));
  const clusters = topics(rows)
    .map((t, i) => ({
      id: i + 1,
      name: t[0]!.title,
      items: t.map((r) => ({ id: r.id, kind: r.kind, by: nameOf(r.by), title: r.title, day: r.day, mine: r.by === ctx.me })),
    }));
  const links: { a: number; b: number; type: string }[] = [
    ...rows.filter((r) => r.answer && ids.has(r.answer)).map((r) => ({ a: r.answer!, b: r.id, type: "answer" })),
    // 補足・反対・質問（つけたもの → 元のもの）
    ...(ctx.g.prepare("SELECT a, b, kind FROM rels").all() as { a: number; b: number; kind: string }[]).filter((l) => ids.has(l.a) && ids.has(l.b)).map((l) => ({ a: l.a, b: l.b, type: l.kind })),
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

/* ───────── チームのノートでテスト（結果は本人の個人のデータにだけ置く） ───────── */

type Verdict = "ok" | "part" | "no";
interface TPoint {
  point: string;
  quote: string;
  item: { id: number; title: string; by: string };
}

/** ノート（共有の番号）から問いを作る */
export async function startTeamQuiz(ctx: GCtx, ids: number[]): Promise<{ id: number }> {
  const notes = ids
    .map((id) => item(ctx.g, id))
    .filter((r): r is ItemRow => !!r && r.kind === "note")
    .slice(0, 8);
  if (!notes.length) throw new UserError("チームのノートがまだありません。");
  const { items } = await ctx.llm.run(makeTeamQuiz, { notes: notes.map((r) => ({ id: r.id, title: r.title, text: r.text.slice(0, 3000) })) });
  const ok = new Set(notes.map((r) => r.id));
  const qs = items.map((q) => ({ ...q, notes: q.notes.filter((n) => ok.has(n)) })).filter((q) => q.notes.length);
  if (!qs.length) throw new UserError("問いを作れませんでした。もう一度お試しください。");
  const db = ctx.personal(ctx.me);
  const title = notes[0]!.title;
  return {
    id: db.transaction(() => {
      const qid = Number(db.prepare("INSERT INTO team_quizzes(title, day, created_at, project) VALUES (?, ?, ?, ?)").run(title, ctx.today, nowIso(), ctx.pid).lastInsertRowid);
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

export function getTeamQuiz(ctx: GCtx, id: number) {
  const db = ctx.personal(ctx.me);
  const q = db.prepare("SELECT id, title, day FROM team_quizzes WHERE id = ? AND project = ?").get(id, ctx.pid) as { id: number; title: string; day: string } | undefined;
  if (!q) throw new UserError("テストが見つかりません。");
  const items = (db.prepare("SELECT * FROM team_quiz_items WHERE quiz_id = ? ORDER BY idx").all(id) as TItemRow[]).map(tItemOut);
  return { ...q, items, score: tScore(db, id) };
}

/** 答えを、元にしたチームのノートだけを根拠に確かめる。根拠の文は、本当にあるものだけを残す */
export async function answerTeamItem(ctx: GCtx, itemId: number, answer: string) {
  const db = ctx.personal(ctx.me);
  const r = db.prepare("SELECT i.* FROM team_quiz_items i JOIN team_quizzes q ON q.id = i.quiz_id WHERE i.id = ? AND q.project = ?").get(itemId, ctx.pid) as TItemRow | undefined;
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

/** 開発用：メンバーの一覧と、今のメンバー */
export function members(me: string) {
  return { me, members: MEMBERS.map((m) => ({ ...m })) };
}
