import type { DB } from "../db.js";
import { dot, embedder, fromBlob } from "../embed.js";

/**
 * 聞き直し：別々の会話で、ほぼ同じことを聞いている自分の発言のまとまり。
 * 埋め込みの近さだけで見つける（AI は使わない）。
 */
export interface RepeatItem {
  turnId: number;
  convId: number;
  day: string;
  ai: string;
  title: string;
}

export interface RepeatGroup {
  /** まとまりの中でいちばん古い発言の id（効く説明と結び付ける目印） */
  key: number;
  items: RepeatItem[];
  convIds: number[];
  themeId: number | null;
  latestDay: string;
}

// 最後に計算した結果（データベースとスキーマごと）。発言が増えたり隠したりしたら計算し直す
const memos = new WeakMap<object, Map<string, { stamp: string; groups: RepeatGroup[] }>>();

export async function repeatGroups(db: DB): Promise<RepeatGroup[]> {
  const stamp = JSON.stringify(
    (await db.prepare("SELECT COUNT(*) n, MAX(t.id) m, (SELECT COUNT(*) FROM convs WHERE hidden = 1 OR merged_into IS NOT NULL) h FROM turns t").get()),
  );
  const byBackend = memos.get(db.backend) ?? new Map<string, { stamp: string; groups: RepeatGroup[] }>();
  memos.set(db.backend, byBackend);
  const memo = byBackend.get(db.schema);
  if (memo && memo.stamp === stamp) return memo.groups;
  const rows = (await db
    .prepare(
      `SELECT t.id, t.emb, COALESCE(c.merged_into, c.id) AS conv_id, c.day, c.ai, c.theme_id
       FROM turns t JOIN convs c ON c.id = t.conv_id
       WHERE t.role = 'user' AND t.hide IS NULL AND t.emb IS NOT NULL AND c.hidden = 0 AND c.source != 'wakeline'
       ORDER BY c.day, t.id`,
    )
    .all()) as { id: number; emb: Buffer; conv_id: number; day: string; ai: string; theme_id: number | null }[];
  const vecs = rows.map((r) => fromBlob(r.emb)!);
  const parent = rows.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i]!)));
  const th = embedder().th.same;
  for (let i = 0; i < rows.length; i++) {
    for (let j = i + 1; j < rows.length; j++) {
      if (rows[i]!.conv_id === rows[j]!.conv_id) continue;
      if (dot(vecs[i]!, vecs[j]!) >= th) parent[find(i)] = find(j);
    }
  }
  const byRoot = new Map<number, number[]>();
  rows.forEach((_, i) => {
    const r = find(i);
    byRoot.set(r, [...(byRoot.get(r) ?? []), i]);
  });
  const titles = new Map(
    ((await db.prepare("SELECT id, title, theme_id FROM convs").all()) as { id: number; title: string; theme_id: number | null }[]).map((c) => [c.id, c]),
  );
  const groups: RepeatGroup[] = [];
  for (const idx of byRoot.values()) {
    const convIds = [...new Set(idx.map((i) => rows[i]!.conv_id))];
    if (convIds.length < 2) continue;
    // 1つの会話からは最初の発言だけを数える
    const seen = new Set<number>();
    const items: RepeatItem[] = [];
    for (const i of idx) {
      const r = rows[i]!;
      if (seen.has(r.conv_id)) continue;
      seen.add(r.conv_id);
      items.push({ turnId: r.id, convId: r.conv_id, day: r.day, ai: r.ai, title: titles.get(r.conv_id)?.title ?? "" });
    }
    items.sort((a, b) => (a.day === b.day ? a.turnId - b.turnId : a.day < b.day ? -1 : 1));
    const themeCount = new Map<number, number>();
    for (const c of convIds) {
      const t = titles.get(c)?.theme_id;
      if (t) themeCount.set(t, (themeCount.get(t) ?? 0) + 1);
    }
    const themeId = [...themeCount.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
    groups.push({ key: Math.min(...idx.map((i) => rows[i]!.id)), items, convIds, themeId, latestDay: items[items.length - 1]!.day });
  }
  groups.sort((a, b) => b.items.length - a.items.length || (a.latestDay < b.latestDay ? 1 : -1));
  byBackend.set(db.schema, { stamp, groups });
  return groups;
}
