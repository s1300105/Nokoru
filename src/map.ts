import { nowIso } from "./config.js";
import type { DB } from "./db.js";
import { deleteConvs, parseRef, ref, type ConvRow } from "./convs/store.js";
import { logReaction } from "./log.js";

/**
 * ホームの地図。テーマは丸い塊、○ は会話、● はノート。
 * 位置はテーマの円の中の相対位置で持ち、塊の大きさと並びは毎回ここで決める。
 */
export interface MapNode {
  ref: string;
  kind: "conv" | "note";
  label: string;
  ai: string;
  day: string;
  theme: number;
  x: number;
  y: number;
  parent: string | null;
  folded: boolean;
  made: boolean;
  merged: number;
  noted: boolean;
}

export function mapView(db: DB) {
  const themes = db.prepare("SELECT id, name FROM themes ORDER BY id").all() as { id: number; name: string }[];
  const convs = db.prepare("SELECT * FROM convs WHERE hidden = 0 AND merged_into IS NULL AND theme_id IS NOT NULL").all() as ConvRow[];
  const notes = db.prepare("SELECT id, title, day, theme_id, parent, folded, x, y FROM notes WHERE status = 'saved' AND theme_id IS NOT NULL").all() as {
    id: number;
    title: string;
    day: string;
    theme_id: number;
    parent: string | null;
    folded: number;
    x: number;
    y: number;
  }[];
  const mergedCount = new Map(
    (db.prepare("SELECT merged_into AS id, COUNT(*) n FROM convs WHERE merged_into IS NOT NULL GROUP BY merged_into").all() as { id: number; n: number }[]).map((r) => [
      r.id,
      r.n,
    ]),
  );
  // まとめた会話を指していたら、まとめ先に読み替える
  const rootOf = new Map((db.prepare("SELECT id, merged_into FROM convs WHERE merged_into IS NOT NULL").all() as { id: number; merged_into: number }[]).map((r) => [r.id, r.merged_into]));
  const root = (id: number) => {
    let x = id;
    for (let i = 0; i < 10 && rootOf.has(x); i++) x = rootOf.get(x)!;
    return x;
  };
  const sources = (db.prepare("SELECT note_id, conv_id FROM note_convs").all() as { note_id: number; conv_id: number }[]).map((s) => ({
    note: ref("n", s.note_id),
    conv: ref("c", root(s.conv_id)),
  }));
  const noted = new Set(sources.map((s) => s.conv));

  const count = new Map<number, number>();
  for (const c of convs) count.set(c.theme_id!, (count.get(c.theme_id!) ?? 0) + 1);
  for (const n of notes) count.set(n.theme_id, (count.get(n.theme_id) ?? 0) + 1);
  const circles = packCircles(themes.filter((t) => count.get(t.id)).map((t) => ({ id: t.id, name: t.name, n: count.get(t.id)! })));
  const byTheme = new Map(circles.map((c) => [c.id, c]));
  const at = (theme: number, x: number, y: number) => {
    const c = byTheme.get(theme)!;
    return { x: Math.round(c.cx + x * c.r * 0.9), y: Math.round(c.cy + y * c.r * 0.9) };
  };
  const nodes: MapNode[] = [
    ...convs.map((c) => ({
      ref: ref("c", c.id),
      kind: "conv" as const,
      label: c.title,
      ai: c.ai,
      day: c.day,
      theme: c.theme_id!,
      ...at(c.theme_id!, c.x, c.y),
      parent: c.parent,
      folded: !!c.folded,
      made: c.source === "nokoru",
      merged: mergedCount.get(c.id) ?? 0,
      noted: noted.has(ref("c", c.id)),
    })),
    ...notes.map((n) => ({
      ref: ref("n", n.id),
      kind: "note" as const,
      label: n.title || "（題なし）",
      ai: "",
      day: n.day,
      theme: n.theme_id,
      ...at(n.theme_id, n.x, n.y),
      parent: n.parent,
      folded: !!n.folded,
      made: false,
      merged: 0,
      noted: false,
    })),
  ];
  spread(nodes, circles);
  const present = new Set(nodes.map((n) => n.ref));
  for (const n of nodes) if (n.parent && !present.has(n.parent)) n.parent = null;
  const rels = (db.prepare("SELECT a, b, kind FROM note_rels").all() as { a: number; b: number; kind: string }[])
    .map((r) => ({ a: ref("n", r.a), b: ref("n", r.b), kind: r.kind }))
    .filter((r) => present.has(r.a) && present.has(r.b));
  const clues: Record<string, { note: string; kind: string }[]> = {};
  for (const c of db.prepare("SELECT conv_id, note_id, kind FROM clues ORDER BY score DESC").all() as { conv_id: number; note_id: number; kind: string }[]) {
    const cr = ref("c", root(c.conv_id));
    const nr = ref("n", c.note_id);
    if (!present.has(cr) || !present.has(nr)) continue;
    (clues[cr] ??= []).push({ note: nr, kind: c.kind });
  }
  const convNodes = nodes.filter((n) => n.kind === "conv" && !n.made);
  return {
    themes: circles,
    nodes,
    rels,
    sources: sources.filter((s) => present.has(s.note) && present.has(s.conv)),
    clues,
    counts: { notes: notes.length, convs: convNodes.length, noted: convNodes.filter((n) => n.noted).length },
  };
}

/**
 * 見せるときだけ、テーマの円の中で点を広げ、近すぎる点どうしを離す（保存はしない）。
 * 近い話題ほど近くに置くので、そのままだと円の真ん中に集まってしまうため。
 */
function spread(nodes: MapNode[], circles: { id: number; cx: number; cy: number; r: number }[]): void {
  const GAP = 34;
  for (const c of circles) {
    const ns = nodes.filter((n) => n.theme === c.id);
    if (!ns.length) continue;
    // 点の重心を円の中心にそろえてから広げる（片側に寄らないように）
    const mx = ns.reduce((s, n) => s + n.x, 0) / ns.length;
    const my = ns.reduce((s, n) => s + n.y, 0) / ns.length;
    const maxd = Math.max(...ns.map((n) => Math.hypot(n.x - mx, n.y - my)));
    const k = maxd > 0 ? Math.max(1, Math.min(3, (c.r * 0.7) / maxd)) : 1;
    const pts = ns.map((n) => ({ x: c.cx + (n.x - mx) * k, y: c.cy + (n.y - my) * k }));
    const lim = c.r * 0.8;
    for (let it = 0; it < 120; it++) {
      let moved = false;
      for (let i = 0; i < pts.length; i++)
        for (let j = i + 1; j < pts.length; j++) {
          const a = pts[i]!;
          const b = pts[j]!;
          let dx = b.x - a.x;
          let dy = b.y - a.y;
          let d = Math.hypot(dx, dy);
          if (d >= GAP) continue;
          if (d < 0.01) {
            // まったく同じ位置：番号から決まる向きにずらす
            const ang = (i * 2.399 + j) % (2 * Math.PI);
            [dx, dy, d] = [Math.cos(ang), Math.sin(ang), 1];
          }
          const push = (GAP - d) / 2 / d;
          a.x -= dx * push;
          a.y -= dy * push;
          b.x += dx * push;
          b.y += dy * push;
          moved = true;
        }
      for (const p of pts) {
        const d = Math.hypot(p.x - c.cx, p.y - c.cy);
        if (d > lim) {
          p.x = c.cx + ((p.x - c.cx) * lim) / d;
          p.y = c.cy + ((p.y - c.cy) * lim) / d;
        }
      }
      if (!moved) break;
    }
    ns.forEach((n, i) => {
      n.x = Math.round(pts[i]!.x);
      n.y = Math.round(pts[i]!.y);
    });
  }
}

/** テーマの塊を、大きいものから順に、重ならないよう渦巻き状に並べる */
function packCircles(themes: { id: number; name: string; n: number }[]) {
  const out: { id: number; name: string; n: number; cx: number; cy: number; r: number }[] = [];
  const sorted = [...themes].sort((a, b) => b.n - a.n || a.id - b.id);
  for (const t of sorted) {
    const r = Math.round(46 + 30 * Math.sqrt(t.n));
    if (!out.length) {
      out.push({ ...t, cx: 0, cy: 0, r });
      continue;
    }
    for (let k = 1; k < 4000; k++) {
      const a = k * 0.35;
      const d = k * 2.2;
      const cx = Math.round(Math.cos(a) * d * 1.35);
      const cy = Math.round(Math.sin(a) * d);
      if (out.every((o) => Math.hypot(o.cx - cx, o.cy - cy) >= o.r + r + 26)) {
        out.push({ ...t, cx, cy, r });
        break;
      }
    }
  }
  return out;
}

/* ───────── 地図の直し（すべて元に戻せる・記録に残す） ───────── */

function logOp(db: DB, kind: string, target: string, before: unknown): number {
  return Number(db.prepare("INSERT INTO ops(kind, target, before, at) VALUES (?, ?, ?, ?)").run(kind, target, JSON.stringify(before), nowIso()).lastInsertRowid);
}

function convRow(db: DB, r: string): ConvRow {
  const p = parseRef(r);
  if (!p || p.kind !== "c") throw new UserError("会話を選んでください。");
  const c = db.prepare("SELECT * FROM convs WHERE id = ?").get(p.id) as ConvRow | undefined;
  if (!c) throw new UserError("会話が見つかりません。");
  return c;
}

export class UserError extends Error {}

export function recordImport(db: DB, convRef: string): number {
  return logOp(db, "import", convRef, {});
}

export function merge(db: DB, from: string, to: string): number {
  if (from === to) throw new UserError("ちがう会話を選んでください。");
  const a = convRow(db, from);
  const b = convRow(db, to);
  if (a.merged_into || b.merged_into) throw new UserError("まとめた会話は選べません。");
  db.prepare("UPDATE convs SET merged_into = ? WHERE id = ?").run(b.id, a.id);
  logReaction(db, { stype: "map", target: from, reaction: "merge", userText: to });
  return logOp(db, "merge", from, { into: to });
}

export function hide(db: DB, r: string): number {
  const c = convRow(db, r);
  db.prepare("UPDATE convs SET hidden = 1 WHERE id = ?").run(c.id);
  logReaction(db, { stype: "map", target: r, reaction: "hide" });
  return logOp(db, "hide", r, {});
}

function getParent(db: DB, r: string): string | null {
  const p = parseRef(r);
  if (!p) throw new UserError("点が見つかりません。");
  const row = db.prepare(`SELECT parent FROM ${p.kind === "c" ? "convs" : "notes"} WHERE id = ?`).get(p.id) as { parent: string | null } | undefined;
  if (!row) throw new UserError("点が見つかりません。");
  return row.parent;
}

function setParent(db: DB, r: string, parent: string | null): void {
  const p = parseRef(r)!;
  db.prepare(`UPDATE ${p.kind === "c" ? "convs" : "notes"} SET parent = ? WHERE id = ?`).run(parent, p.id);
}

export function chooseParent(db: DB, r: string, parent: string | null): number {
  const before = getParent(db, r);
  if (parent) {
    if (parent === r) throw new UserError("自分自身は親にできません。");
    getParent(db, parent);
    // 自分の子孫は親にできない
    for (let x: string | null = parent, i = 0; x && i < 50; i++) {
      x = getParent(db, x);
      if (x === r) throw new UserError("自分の子孫は親にできません。");
    }
  }
  setParent(db, r, parent);
  logReaction(db, { stype: "map", target: r, reaction: parent ? "parent" : "unparent", userText: parent ?? "" });
  return logOp(db, "parent", r, { parent: before });
}

export function fold(db: DB, r: string, folded: boolean): void {
  const p = parseRef(r);
  if (!p) throw new UserError("点が見つかりません。");
  db.prepare(`UPDATE ${p.kind === "c" ? "convs" : "notes"} SET folded = ? WHERE id = ?`).run(folded ? 1 : 0, p.id);
}

export function undo(db: DB, opId: number): void {
  const op = db.prepare("SELECT * FROM ops WHERE id = ? AND undone = 0").get(opId) as { kind: string; target: string; before: string } | undefined;
  if (!op) throw new UserError("元に戻せるものがありません。");
  const before = JSON.parse(op.before);
  const p = parseRef(op.target)!;
  if (op.kind === "merge") db.prepare("UPDATE convs SET merged_into = NULL WHERE id = ?").run(p.id);
  else if (op.kind === "hide") db.prepare("UPDATE convs SET hidden = 0 WHERE id = ?").run(p.id);
  else if (op.kind === "parent") setParent(db, op.target, before.parent ?? null);
  else if (op.kind === "import") deleteConvs(db, [p.id]);
  db.prepare("UPDATE ops SET undone = 1 WHERE id = ?").run(opId);
  logReaction(db, { stype: "map", target: op.target, reaction: `undo-${op.kind}` });
}
