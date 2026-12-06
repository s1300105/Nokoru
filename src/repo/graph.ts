import { daysBetween } from "../config.js";
import type { DB } from "../db.js";
import { getKind, OTHER_SLOT } from "../kinds.js";

/** 地図に描くもの。位置は保存したものをそのまま使う（位置は保つ） */
export interface GraphData {
  mountains: { id: number; name: string; namedByUser: boolean }[];
  nodes: {
    id: number;
    kind: string;
    title: string;
    mountain: number;
    x: number;
    y: number;
    touchedOn: string;
    /** 最後に触れてからの日数 */
    age: number;
    starred: boolean;
    reasks: number;
    kit: number;
    own: boolean;
    sources: string[];
    /** まだ聞いていない必須の枠がある */
    unasked: boolean;
  }[];
  edges: { id: number; a: number; b: number; type: string; status: "proposed" | "confirmed" }[];
}

/**
 * 全体（focus なし）か、focus のノードとその隣（線1本でつながるもの）だけを返す。
 */
export function getGraph(db: DB, today: string, focus?: number[]): GraphData {
  let edges = db
    .prepare(`SELECT id, a_id AS a, b_id AS b, type, status FROM edges WHERE status != 'rejected' ORDER BY id`)
    .all() as GraphData["edges"];
  let keep: Set<number> | undefined;
  if (focus) {
    keep = new Set(focus);
    for (const e of edges) {
      if (focus.includes(e.a)) keep.add(e.b);
      if (focus.includes(e.b)) keep.add(e.a);
    }
    edges = edges.filter((e) => keep!.has(e.a) && keep!.has(e.b));
  }

  const rows = db
    .prepare(
      `SELECT n.id, n.kind, n.title, n.mountain_id, n.x, n.y, n.touched_on, n.starred, n.own_summary,
              (SELECT COUNT(*) FROM reasks r WHERE r.node_id = n.id) AS reasks,
              (SELECT COUNT(*) FROM parts p WHERE p.node_id IS NULL AND p.ai_node_id = n.id AND p.superseded_by IS NULL) AS kit
         FROM nodes n ORDER BY n.id`,
    )
    .all() as any[];
  const partRows = db
    .prepare(
      `SELECT COALESCE(node_id, ai_node_id) AS node, COALESCE(slot, ai_slot) AS slot, source FROM parts WHERE superseded_by IS NULL`,
    )
    .all() as { node: number; slot: string; source: string }[];

  const nodes = rows
    .filter((r) => !keep || keep.has(r.id))
    .map((r) => {
      const mine = partRows.filter((p) => p.node === r.id);
      const filled = new Set(mine.map((p) => p.slot));
      const required = (getKind(r.kind)?.slots ?? []).filter((s) => s.required && s.id !== OTHER_SLOT);
      return {
        id: r.id,
        kind: r.kind,
        title: r.title,
        mountain: r.mountain_id,
        x: r.x,
        y: r.y,
        touchedOn: r.touched_on,
        age: Math.max(0, daysBetween(r.touched_on, today)),
        starred: r.starred === 1,
        reasks: r.reasks,
        kit: r.kit,
        own: r.own_summary !== "",
        sources: [...new Set(mine.map((p) => p.source))],
        unasked: required.some((s) => !filled.has(s.id)),
      };
    });
  const used = new Set(nodes.map((n) => n.mountain));
  const mountains = (db.prepare(`SELECT id, name, named_by_user FROM mountains ORDER BY id`).all() as any[])
    .filter((m) => used.has(m.id))
    .map((m) => ({ id: m.id, name: m.name, namedByUser: m.named_by_user === 1 }));
  return { mountains, nodes, edges };
}
