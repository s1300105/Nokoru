import { md } from "../config.js";
import type { Ctx } from "../convs/importer.js";
import { turnText } from "../convs/store.js";
import type { DB } from "../db.js";
import { dot, embedder, fromBlob } from "../embed.js";
import { CELL_LABELS, judge, type Cell } from "../llm/tasks.js";
import { lastReaction, logReaction } from "../log.js";
import { UserError } from "../map.js";
import { ensurePartEmbs, kindName } from "../notes.js";

/**
 * 過去と比べる（ノートごと・2×2）。マスを押したときにだけ作る。
 *   A 問いの変化           … 過去の問い × 今の問い
 *   B 解けそうな疑問       … 過去の問い × 今のノート
 *   C 前に自分で書いていたこと … 過去のノート × 今の問い
 *   D 考えが変わったところ … 過去のノート × 今のノート
 * 候補は埋め込みで選び、種類は軽いモデルが決める。
 */
interface Item {
  id: string;
  text: string;
  where: string;
  day: string;
  emb: Float32Array;
  /** 開くときの行き先：ノートなら n12、会話なら c3 */
  open: string;
}

const STATEMENT = ["sum", "basis", "reason", "ts", "ng"];

function cacheGet(db: DB, key: string, stamp: string): unknown {
  const r = db.prepare("SELECT stamp, value FROM cache WHERE key = ?").get(key) as { stamp: string; value: string } | undefined;
  return r && r.stamp === stamp ? JSON.parse(r.value) : null;
}

function cacheSet(db: DB, key: string, stamp: string, value: unknown): void {
  db.prepare("INSERT OR REPLACE INTO cache(key, stamp, value) VALUES (?, ?, ?)").run(key, stamp, JSON.stringify(value));
}

function stampFor(db: DB, noteId: number): string {
  return JSON.stringify(db.prepare("SELECT (SELECT updated_at FROM notes WHERE id = ?) u, (SELECT COUNT(*) FROM notes WHERE status = 'saved') n, (SELECT MAX(id) FROM turns) t").get(noteId));
}

function noteRow(db: DB, id: number) {
  const n = db.prepare("SELECT id, title, day FROM notes WHERE id = ? AND status = 'saved'").get(id) as { id: number; title: string; day: string } | undefined;
  if (!n) throw new UserError("保存したノートを選んでください。");
  return n;
}

function partItems(db: DB, where: string, params: unknown[], label: (p: { kind: string; label: string; day: string; nid: number }) => string): Item[] {
  return (
    db
      .prepare(`SELECT p.id, p.kind, p.label, p.text, p.emb, n.day, n.id AS nid FROM parts p JOIN notes n ON n.id = p.note_id WHERE n.status = 'saved' AND p.emb IS NOT NULL AND p.text != '' AND ${where}`)
      .all(...params) as { id: number; kind: string; label: string; text: string; emb: Buffer; day: string; nid: number }[]
  ).map((p) => ({ id: `p${p.id}`, text: p.text, where: label(p), day: p.day, emb: fromBlob(p.emb)!, open: `n${p.nid}` }));
}

function convQuestions(db: DB, where: string, params: unknown[], label: (day: string) => string): Item[] {
  return (
    db
      .prepare(
        `SELECT t.id, t.emb, c.day, COALESCE(c.merged_into, c.id) AS cid FROM turns t JOIN convs c ON c.id = t.conv_id
         WHERE t.role = 'user' AND t.hide IS NULL AND t.emb IS NOT NULL AND c.source != 'wakeline' AND ${where}`,
      )
      .all(...params) as { id: number; emb: Buffer; day: string; cid: number }[]
  ).map((t) => ({ id: `t${t.id}`, text: "", where: label(t.day), day: t.day, emb: fromBlob(t.emb)!, open: `c${t.cid}` }));
}

function gather(db: DB, noteId: number) {
  const n = noteRow(db, noteId);
  const kn = (p: { kind: string; label: string }) => kindName(db, p.kind, p.label);
  const linked = `(c.id IN (SELECT conv_id FROM note_convs WHERE note_id = ${n.id}) OR c.merged_into IN (SELECT conv_id FROM note_convs WHERE note_id = ${n.id}))`;
  let nowQ = convQuestions(db, linked, [], (d) => `${md(d)} に AI に聞いたこと`);
  if (!nowQ.length) nowQ = partItems(db, "n.id = ? AND p.kind = 'q'", [n.id], (p) => `${md(p.day)} のノートの${kn(p)}`);
  const nowS = partItems(db, `n.id = ? AND p.kind IN (${STATEMENT.map((k) => `'${k}'`).join(",")})`, [n.id], (p) => `${md(p.day)} のノートの${kn(p)}`);
  const older = "(n.day < ? OR (n.day = ? AND n.id < ?))";
  const pastQ = [
    ...partItems(db, `${older} AND p.kind = 'q'`, [n.day, n.day, n.id], (p) => `${md(p.day)} のノートの${kn(p)}`),
    ...convQuestions(db, `c.day < ? AND NOT ${linked}`, [n.day], (d) => `${md(d)} の聞いたこと`),
  ];
  const pastS = partItems(db, `${older} AND p.kind IN (${STATEMENT.map((k) => `'${k}'`).join(",")})`, [n.day, n.day, n.id], (p) => `${md(p.day)} のノートの${kn(p)}`);
  return { n, nowQ, nowS, pastQ, pastS };
}

function textOf(db: DB, it: Item): string {
  return it.text || turnText(db, Number(it.id.slice(1)));
}

export function compareState(db: DB, noteId: number) {
  noteRow(db, noteId);
  const stamp = stampFor(db, noteId);
  const out: Record<string, number | null> = {};
  for (const c of ["A", "B", "C", "D"] as Cell[]) {
    const v = cacheGet(db, `cmp:${noteId}:${c}`, stamp) as unknown[] | null;
    out[c] = v ? v.length : null;
  }
  return out;
}

export async function runCell(ctx: Ctx, noteId: number, cell: Cell) {
  const { db, llm } = ctx;
  await ensurePartEmbs(db);
  const stamp = stampFor(db, noteId);
  const key = `cmp:${noteId}:${cell}`;
  let items = cacheGet(db, key, stamp) as CellItem[] | null;
  if (!items) {
    const g = gather(db, noteId);
    const [past, now] = cell === "A" ? [g.pastQ, g.nowQ] : cell === "B" ? [g.pastQ.filter((p) => p.id.startsWith("p")), g.nowS] : cell === "C" ? [g.pastS, g.nowQ] : [g.pastS, g.nowS];
    const th = embedder().th.near;
    const pairs: { past: Item; now: Item; s: number }[] = [];
    for (const p of past) for (const q of now) {
      const s = dot(p.emb, q.emb);
      if (s >= th) pairs.push({ past: p, now: q, s });
    }
    pairs.sort((a, b) => b.s - a.s);
    const usedPast = new Set<string>();
    const nowUse = new Map<string, number>();
    const picked = pairs
      .filter((p) => {
        if (usedPast.has(p.past.id) || (nowUse.get(p.now.id) ?? 0) >= 2) return false;
        usedPast.add(p.past.id);
        nowUse.set(p.now.id, (nowUse.get(p.now.id) ?? 0) + 1);
        return true;
      })
      .slice(0, 6);
    items = [];
    if (picked.length) {
      const texts = picked.map((p) => ({ past: textOf(db, p.past), now: textOf(db, p.now) }));
      const res = await llm.run(judge, { cell, pairs: picked.map((p, i) => ({ id: i, past: texts[i]!.past, now: texts[i]!.now, sim: p.s })) });
      const allowed = CELL_LABELS[cell].filter((l) => l !== "なし" && l !== "変わっていない") as readonly string[];
      for (const r of res.items) {
        const p = picked[r.id];
        if (!p || !allowed.includes(r.label)) continue;
        items.push({
          key: `${cell}:${p.past.id}:${p.now.id}`,
          label: r.label,
          meta: r.meta,
          past: texts[r.id]!.past,
          pastFrom: p.past.where,
          pastOpen: p.past.open,
          now: texts[r.id]!.now,
          nowFrom: p.now.where,
          score: Math.round(p.s * 1000) / 1000,
        });
      }
    }
    cacheSet(db, key, stamp, items);
    logReaction(db, { stype: "compare", target: `n${noteId}:${cell}`, reaction: "run", method: "embedding+llm", model: llm.modelFor(judge as never), promptVersion: judge.version });
  }
  return items.map((it) => ({ ...it, state: lastReaction(db, "compare", `n${noteId}:${it.key}`) }));
}

export interface CellItem {
  key: string;
  label: string;
  meta: string;
  past: string;
  pastFrom: string;
  pastOpen: string;
  now: string;
  nowFrom: string;
  score: number;
}

export function reactCell(db: DB, noteId: number, item: CellItem, reaction: string): void {
  if (!["dismissed", "later", "solved", "kept", "forgot", "reset", "reveal"].includes(reaction)) throw new UserError("知らない反応です。");
  logReaction(db, {
    stype: "compare",
    target: `n${noteId}:${item.key}`,
    reaction,
    method: "embedding+llm",
    score: item.score,
    model: "",
    promptVersion: judge.version,
    userText: JSON.stringify({ past: item.past, pastFrom: item.pastFrom, now: item.now, nowFrom: item.nowFrom }),
  });
}

/* ───────── 分析：考えが変わったところ（ノートどうしを、テーマごとに） ───────── */

export async function changes(ctx: Ctx, run: boolean) {
  const { db, llm } = ctx;
  const stamp = JSON.stringify(db.prepare("SELECT COUNT(*) n, MAX(updated_at) u FROM notes WHERE status = 'saved'").get());
  const cached = cacheGet(db, "changes", stamp);
  if (cached || !run) return cached as ChangeItem[] | null;
  await ensurePartEmbs(db);
  const parts = (
    db
      .prepare(
        `SELECT p.id, p.text, p.emb, p.kind, n.id AS nid, n.day, n.theme_id, t.name AS theme FROM parts p JOIN notes n ON n.id = p.note_id LEFT JOIN themes t ON t.id = n.theme_id
         WHERE n.status = 'saved' AND p.emb IS NOT NULL AND p.text != '' AND p.kind IN (${STATEMENT.map((k) => `'${k}'`).join(",")})`,
      )
      .all() as { id: number; text: string; emb: Buffer; nid: number; day: string; theme_id: number; theme: string }[]
  ).map((p) => ({ ...p, v: fromBlob(p.emb)! }));
  const th = embedder().th.near;
  const best = new Map<string, { a: (typeof parts)[number]; b: (typeof parts)[number]; s: number }>();
  for (const a of parts)
    for (const b of parts) {
      if (a.theme_id !== b.theme_id || a.nid === b.nid || !(a.day < b.day || (a.day === b.day && a.nid < b.nid))) continue;
      const s = dot(a.v, b.v);
      if (s < th) continue;
      const k = `${a.nid}:${b.nid}`;
      if (!best.has(k) || best.get(k)!.s < s) best.set(k, { a, b, s });
    }
  const picked = [...best.values()].sort((x, y) => y.s - x.s).slice(0, 12);
  const items: ChangeItem[] = [];
  if (picked.length) {
    const res = await llm.run(judge, { cell: "D", pairs: picked.map((p, i) => ({ id: i, past: p.a.text, now: p.b.text, sim: p.s })) });
    for (const r of res.items) {
      const p = picked[r.id];
      if (!p || !["条件が付いた", "逆になった", "理由が増えた"].includes(r.label)) continue;
      items.push({ kind: r.label, theme: p.b.theme ?? "", d0: md(p.a.day), before: p.a.text, d1: md(p.b.day), after: p.b.text, noteId: p.b.nid, themeId: p.b.theme_id });
    }
  }
  cacheSet(db, "changes", stamp, items);
  logReaction(db, { stype: "changes", target: "all", reaction: "run", method: "embedding+llm", model: llm.modelFor(judge as never), promptVersion: judge.version });
  return items;
}

export interface ChangeItem {
  kind: string;
  theme: string;
  d0: string;
  before: string;
  d1: string;
  after: string;
  noteId: number;
  themeId: number;
}

export { cacheGet, cacheSet };
