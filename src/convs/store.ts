import type { DB } from "../db.js";
import { dot, fromBlob, toBlob } from "../embed.js";
import { seal, unseal } from "../secret.js";
import { hiddenStub, type HideReason } from "./filler.js";
import { maskPii } from "./pii.js";
import type { RawTurn } from "./parse.js";
import type { ThemeHint } from "../llm/tasks.js";
import { t } from "../i18n.js";

export interface ConvRow {
  id: number;
  source: string;
  ai: string;
  title: string;
  summary: string;
  theme_id: number | null;
  day: string;
  hidden: number;
  merged_into: number | null;
  parent: string | null;
  folded: number;
  x: number;
  y: number;
  pinned: number;
  emb: Buffer | null;
}

export interface Turn {
  id: number;
  convId: number;
  idx: number;
  role: "user" | "ai";
  text: string;
  hide: HideReason | null;
}

export async function insertTurns(db: DB, convId: number, turns: RawTurn[], userEmbs: Map<number, Float32Array>): Promise<void> {
  const ins = db.prepare("INSERT INTO turns(conv_id, idx, role, body, hide, emb) VALUES (?, ?, ?, ?, ?, ?)");
  for (const [i, t] of turns.entries()) {
    const e = userEmbs.get(i);
    await ins.run(convId, i, t.role, seal(t.text), t.hide ?? null, e ? toBlob(e) : null);
  }
}

/** まとめた会話も含めて、発言を日付順に読む */
export async function readTurns(db: DB, convId: number): Promise<Turn[]> {
  const ids = [convId, ...((await db.prepare("SELECT id FROM convs WHERE merged_into = ? ORDER BY day, id").all(convId)) as { id: number }[]).map((r) => r.id)];
  const out: Turn[] = [];
  for (const id of ids) {
    const rows = (await db.prepare("SELECT id, conv_id, idx, role, body, hide FROM turns WHERE conv_id = ? ORDER BY idx").all(id)) as {
      id: number;
      conv_id: number;
      idx: number;
      role: "user" | "ai";
      body: Buffer;
      hide: HideReason | null;
    }[];
    for (const r of rows) out.push({ id: r.id, convId: r.conv_id, idx: r.idx, role: r.role, text: unseal(r.body), hide: r.hide });
  }
  return out;
}

export async function turnText(db: DB, turnId: number): Promise<string> {
  const r = (await db.prepare("SELECT body FROM turns WHERE id = ?").get(turnId)) as { body: Buffer } | undefined;
  return r ? unseal(r.body) : "";
}

/**
 * AI に渡す形：自分の発言は全文、AI の返答は短くする。隠したところは入れない。
 * mask のときは個人情報を伏せる。
 */
export function convForAi(turns: { role: "user" | "ai"; text: string; hide?: HideReason | null }[], ai: string, mask: boolean, limit = 7000) {
  let masked = 0;
  const lines: string[] = [];
  for (const turn of turns) {
    if (turn.hide && turn.hide !== "paste") continue;
    let text = turn.hide ? hiddenStub(turn.hide, turn.text) : turn.role === "ai" ? clip(turn.text, 300) : turn.text;
    if (mask) {
      const m = maskPii(text);
      text = m.text;
      masked += m.count;
    }
    lines.push(t("{0}：{1}", turn.role === "user" ? t("あなた") : ai, text.replace(/\n+/g, " ")));
  }
  let text = lines.join("\n");
  if (text.length > limit) text = text.slice(0, limit) + "\n" + t("（以下略）");
  return { text, masked };
}

function clip(s: string, n: number): string {
  const flat = s.replace(/\s+/g, " ").trim();
  return flat.length > n ? flat.slice(0, n) + "…" : flat;
}

export function ref(kind: "c" | "n", id: number): string {
  return `${kind}${id}`;
}

export function parseRef(r: string): { kind: "c" | "n"; id: number } | null {
  const m = /^([cn])(\d+)$/.exec(r);
  return m ? { kind: m[1] as "c" | "n", id: Number(m[2]) } : null;
}

/** 地図に出ている ○（隠した・まとめた会話は除く） */
export async function visibleConvs(db: DB): Promise<ConvRow[]> {
  return (await db.prepare("SELECT * FROM convs WHERE hidden = 0 AND merged_into IS NULL ORDER BY day, id").all()) as ConvRow[];
}

export interface ThemeCentroid {
  id: number;
  name: string;
  c: Float32Array | null;
  n: number;
}

export async function themeCentroids(db: DB): Promise<ThemeCentroid[]> {
  const themes = (await db.prepare("SELECT id, name FROM themes ORDER BY id").all()) as { id: number; name: string }[];
  const out: ThemeCentroid[] = [];
  for (const t of themes) out.push(await centroidOf(db, t));
  return out;
}

async function centroidOf(db: DB, t: { id: number; name: string }): Promise<ThemeCentroid> {
  {
    const embs = [
      ...((await db.prepare("SELECT emb FROM convs WHERE theme_id = ? AND hidden = 0 AND merged_into IS NULL AND emb IS NOT NULL").all(t.id)) as { emb: Buffer }[]),
      ...((await db.prepare("SELECT emb FROM notes WHERE theme_id = ? AND status = 'saved' AND emb IS NOT NULL").all(t.id)) as { emb: Buffer }[]),
    ].map((r) => fromBlob(r.emb)!);
    if (!embs.length) return { id: t.id, name: t.name, c: null, n: 0 };
    const c = new Float32Array(embs[0]!.length);
    for (const e of embs) for (let i = 0; i < e.length; i++) c[i]! += e[i]!;
    let norm = 0;
    for (const x of c) norm += x * x;
    norm = Math.sqrt(norm) || 1;
    for (let i = 0; i < c.length; i++) c[i]! /= norm;
    return { id: t.id, name: t.name, c, n: embs.length };
  }
}

export async function nearestTheme(db: DB, emb: Float32Array): Promise<{ id: number; name: string; sim: number } | null> {
  let best: { id: number; name: string; sim: number } | null = null;
  for (const t of await themeCentroids(db)) {
    if (!t.c) continue;
    const s = dot(t.c, emb);
    if (!best || s > best.sim) best = { id: t.id, name: t.name, sim: s };
  }
  return best;
}

/** テーマを決めていない点の入り先 */
export const OTHER = "その他";

/** AI にテーマを選んでもらうときに見せる、今のテーマ：名前と、入っている聞いたことの題を新しい順に3つまで */
export async function themeHints(db: DB): Promise<ThemeHint[]> {
  const themes = (await db.prepare("SELECT id, name FROM themes ORDER BY id").all()) as { id: number; name: string }[];
  const rows = (await db
    .prepare(
      `SELECT theme_id, title FROM (
         SELECT theme_id, title, ROW_NUMBER() OVER (PARTITION BY theme_id ORDER BY day DESC, id DESC) AS rn
         FROM convs WHERE hidden = 0 AND merged_into IS NULL AND theme_id IS NOT NULL
       ) t WHERE rn <= 3`,
    )
    .all()) as { theme_id: number; title: string }[];
  // 「その他」はいろいろな話題が入るので、例は見せない
  return themes.map((t) => ({ name: t.name, examples: t.name === OTHER ? [] : rows.filter((r) => r.theme_id === t.id).map((r) => r.title) }));
}

/**
 * 名前からテーマを探す（なければ作る）。大文字と小文字の違いは同じ名前とみなす（Money と money を別のテーマにしない）。
 * 「その他」は、画面の言語の言い方（Other）で来ても、同じ入り先にする。
 */
export async function themeByName(db: DB, name: string, now: string): Promise<number> {
  const given = name.trim() || OTHER;
  const n = given.toLowerCase() === t(OTHER).toLowerCase() ? OTHER : given;
  const hit = (await db.prepare("SELECT id FROM themes WHERE lower(name) = lower(?) ORDER BY id LIMIT 1").get(n)) as { id: number } | undefined;
  if (hit) return hit.id;
  return Number((await db.prepare("INSERT INTO themes(name, created_at) VALUES (?, ?)").run(n, now)).lastInsertRowid);
}

/**
 * テーマの円の中で、似た点の近くに置く。ほかの点と重ならないよう少し押し出す。
 * 返す位置は円の中心からの相対（半径 1）。
 */
export async function placeIn(db: DB, themeId: number, emb: Float32Array | null, near?: { x: number; y: number }): Promise<{ x: number; y: number }> {
  const members = [
    ...((await db.prepare("SELECT x, y, emb FROM convs WHERE theme_id = ? AND hidden = 0 AND merged_into IS NULL").all(themeId)) as {
      x: number;
      y: number;
      emb: Buffer | null;
    }[]),
    ...((await db.prepare("SELECT x, y, emb FROM notes WHERE theme_id = ? AND status = 'saved'").all(themeId)) as { x: number; y: number; emb: Buffer | null }[]),
  ];
  const k = members.length;
  const golden = 2.39996;
  let p: { x: number; y: number };
  if (near) {
    p = { x: near.x + 0.13 * Math.cos(k * golden), y: near.y + 0.13 * Math.sin(k * golden) };
  } else if (!k || !emb) {
    const r = k ? 0.3 + 0.5 * Math.sqrt((k % 7) / 7) : 0;
    p = { x: r * Math.cos(k * golden), y: r * Math.sin(k * golden) };
  } else {
    const scored = members
      .map((m) => ({ m, s: m.emb ? dot(fromBlob(m.emb)!, emb) : -1 }))
      .sort((a, b) => b.s - a.s)
      .slice(0, 3);
    const top = scored[0]!.s;
    let wx = 0,
      wy = 0,
      w = 0;
    for (const { m, s } of scored) {
      const ww = Math.exp((s - top) * 30);
      wx += m.x * ww;
      wy += m.y * ww;
      w += ww;
    }
    p = { x: wx / w + 0.14 * Math.cos(k * golden), y: wy / w + 0.14 * Math.sin(k * golden) };
  }
  for (let it = 0; it < 40; it++) {
    let moved = false;
    for (const m of members) {
      const dx = p.x - m.x,
        dy = p.y - m.y;
      const d = Math.hypot(dx, dy);
      if (d < 0.17) {
        const push = (0.17 - d) / 2 + 0.01;
        const a = d > 1e-6 ? Math.atan2(dy, dx) : it * golden;
        p.x += Math.cos(a) * push;
        p.y += Math.sin(a) * push;
        moved = true;
      }
    }
    const r = Math.hypot(p.x, p.y);
    if (r > 0.84) {
      p.x *= 0.84 / r;
      p.y *= 0.84 / r;
    }
    if (!moved) break;
  }
  return { x: round(p.x), y: round(p.y) };
}

function round(v: number): number {
  return Math.round(v * 1000) / 1000;
}

/** 会話を消す。ノートは残し、「元の会話は削除済み」と出す */
export async function deleteConvs(db: DB, ids: number[]): Promise<number> {
  return db.tx(async () => {
    let n = 0;
    for (const id of ids) {
      const kids = ((await db.prepare("SELECT id FROM convs WHERE merged_into = ?").all(id)) as { id: number }[]).map((r) => r.id);
      for (const cid of [id, ...kids]) {
        await db.prepare("DELETE FROM turns WHERE conv_id = ?").run(cid);
        await db.prepare("DELETE FROM clues WHERE conv_id = ?").run(cid);
        await db.prepare("UPDATE convs SET parent = NULL WHERE parent = ?").run(ref("c", cid));
        await db.prepare("UPDATE notes SET parent = NULL WHERE parent = ?").run(ref("c", cid));
        await db.prepare("UPDATE notes SET side_conv = NULL WHERE side_conv = ?").run(cid);
        await db.prepare("UPDATE explains SET conv_id = NULL WHERE conv_id = ?").run(cid);
        n += (await db.prepare("DELETE FROM convs WHERE id = ?").run(cid)).changes;
      }
    }
    // 中身がなくなったテーマを片付ける（「その他」は、空でも地図に出すので残す）
    await db
      .prepare("DELETE FROM themes WHERE name != ? AND id NOT IN (SELECT theme_id FROM convs WHERE theme_id IS NOT NULL) AND id NOT IN (SELECT theme_id FROM notes WHERE theme_id IS NOT NULL)")
      .run(OTHER);
    return n;
  });
}
