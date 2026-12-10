import { md } from "../config.js";
import type { DB } from "../db.js";
import { dot, embedder, fromBlob } from "../embed.js";
import { ensurePartEmbs } from "../notes.js";
import { cacheGet, type ChangeItem } from "./compare.js";

/** 会話だけのところ：テーマごとに、● ノートと、ノートになっていない ○ を並べる */
export function gaps(db: DB) {
  const themes = db.prepare("SELECT id, name FROM themes ORDER BY id").all() as { id: number; name: string }[];
  return themes
    .map((t) => {
      const notes = (db.prepare("SELECT COUNT(*) n FROM notes WHERE status = 'saved' AND theme_id = ?").get(t.id) as { n: number }).n;
      const convs = db
        .prepare(
          `SELECT id, title, ai, day FROM convs c WHERE theme_id = ? AND hidden = 0 AND merged_into IS NULL AND source != 'wakeline'
           AND NOT EXISTS (SELECT 1 FROM note_convs nc JOIN notes n ON n.id = nc.note_id WHERE nc.conv_id = c.id AND n.status = 'saved')
           ORDER BY day DESC, id DESC`,
        )
        .all(t.id) as { id: number; title: string; ai: string; day: string }[];
      return { id: t.id, name: t.name, notes, open: convs.length, convs: convs.slice(0, 12).map((c) => ({ id: c.id, t: c.title, m: `${c.ai} ・ ${md(c.day)}` })) };
    })
    .filter((g) => g.open > 0)
    .sort((a, b) => b.open - a.open);
}

/**
 * テーマ別の要点。保存したノートの部品を、種類ごとに新しい順に集める（AI は使わない）。
 * よく似た記述は新しいほうだけを残す。
 */
export async function themeBrief(db: DB, themeId: number) {
  await ensurePartEmbs(db);
  const theme = db.prepare("SELECT id, name FROM themes WHERE id = ?").get(themeId) as { id: number; name: string } | undefined;
  if (!theme) return null;
  const notes = db.prepare("SELECT id, day FROM notes WHERE status = 'saved' AND theme_id = ? ORDER BY day DESC, id DESC").all(themeId) as { id: number; day: string }[];
  const parts = db
    .prepare(
      "SELECT p.kind, p.text, p.emb, n.id AS nid, n.day FROM parts p JOIN notes n ON n.id = p.note_id WHERE n.status = 'saved' AND n.theme_id = ? AND p.text != '' ORDER BY n.day DESC, n.id DESC, p.y, p.x",
    )
    .all(themeId) as { kind: string; text: string; emb: Buffer | null; nid: number; day: string }[];
  const th = embedder().th.same;
  const pick = (kind: string, max: number, skip: (t: string) => boolean = () => false) => {
    const kept: { text: string; src: string; noteId: number; v: Float32Array | null }[] = [];
    for (const p of parts) {
      if (p.kind !== kind || skip(p.text)) continue;
      const v = fromBlob(p.emb);
      if (v && kept.some((k) => k.v && dot(k.v, v) >= th)) continue;
      kept.push({ text: p.text, src: md(p.day), noteId: p.nid, v });
      if (kept.length >= max) break;
    }
    return kept.map(({ v: _v, ...rest }) => rest);
  };
  // 過去と比べるで「解けた」にした疑問
  const solved = (
    db
      .prepare(
        `SELECT r.target, r.user_text FROM reactions r WHERE r.stype = 'compare' AND r.reaction = 'solved'
         AND r.id = (SELECT MAX(id) FROM reactions r2 WHERE r2.stype = 'compare' AND r2.target = r.target)`,
      )
      .all() as { target: string; user_text: string }[]
  )
    .map((r) => ({ noteId: Number(/^n(\d+):/.exec(r.target)?.[1]), ...(JSON.parse(r.user_text || "{}") as { past?: string; now?: string; nowFrom?: string }) }))
    .filter((r) => notes.some((n) => n.id === r.noteId) && r.past);
  const solvedQ = new Set(solved.map((s) => s.past));
  const changes = ((cacheGet(db, "changes", JSON.stringify(db.prepare("SELECT COUNT(*) n, MAX(updated_at) u FROM notes WHERE status = 'saved'").get())) ??
    []) as ChangeItem[]).filter((c) => c.themeId === themeId);
  return {
    id: theme.id,
    name: theme.name,
    count: notes.length,
    updated: notes[0]?.day ?? "",
    secs: {
      sum: pick("sum", 5),
      basis: pick("basis", 5),
      q: pick("q", 5, (t) => solvedQ.has(t)),
      chg: changes.map((c) => ({ text: `「${c.before}」（${c.d0}）から「${c.after}」（${c.d1}）へ`, src: `${c.d0} → ${c.d1}`, noteId: c.noteId })),
      solved: solved.map((s) => ({ text: `${s.past} → ${s.now}`, src: s.nowFrom ?? "", noteId: s.noteId })),
    },
  };
}

export function themeList(db: DB) {
  return db
    .prepare(
      "SELECT t.id, t.name, (SELECT COUNT(*) FROM notes n WHERE n.theme_id = t.id AND n.status = 'saved') AS notes FROM themes t ORDER BY notes DESC, t.id",
    )
    .all() as { id: number; name: string; notes: number }[];
}
