import { nowIso } from "./config.js";
import type { DB } from "./db.js";
import { deleteConvs, OTHER, parseRef, ref, type ConvRow } from "./convs/store.js";
import { logReaction } from "./log.js";
import { t } from "./i18n.js";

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

export async function mapView(db: DB) {
  const themes = (await db.prepare("SELECT id, name, cx, cy FROM themes ORDER BY id").all()) as { id: number; name: string; cx: number | null; cy: number | null }[];
  const convs = (await db.prepare("SELECT id, source, ai, title, day, theme_id, parent, folded, x, y, pinned FROM convs WHERE hidden = 0 AND merged_into IS NULL AND theme_id IS NOT NULL").all()) as ConvRow[];
  const notes = (await db.prepare("SELECT id, title, day, theme_id, parent, folded, x, y, pinned FROM notes WHERE status = 'saved' AND theme_id IS NOT NULL").all()) as {
    id: number;
    title: string;
    day: string;
    theme_id: number;
    parent: string | null;
    folded: number;
    x: number;
    y: number;
    pinned: number;
  }[];
  const mergedCount = new Map(
    ((await db.prepare("SELECT merged_into AS id, COUNT(*) n FROM convs WHERE merged_into IS NOT NULL GROUP BY merged_into").all()) as { id: number; n: number }[]).map((r) => [
      r.id,
      r.n,
    ]),
  );
  // まとめた会話を指していたら、まとめ先に読み替える
  const rootOf = new Map(((await db.prepare("SELECT id, merged_into FROM convs WHERE merged_into IS NOT NULL").all()) as { id: number; merged_into: number }[]).map((r) => [r.id, r.merged_into]));
  const root = (id: number) => {
    let x = id;
    for (let i = 0; i < 10 && rootOf.has(x); i++) x = rootOf.get(x)!;
    return x;
  };
  const sources = ((await db.prepare("SELECT note_id, conv_id FROM note_convs").all()) as { note_id: number; conv_id: number }[]).map((s) => ({
    note: ref("n", s.note_id),
    conv: ref("c", root(s.conv_id)),
  }));
  const noted = new Set(sources.map((s) => s.conv));

  const count = new Map<number, number>();
  for (const c of convs) count.set(c.theme_id!, (count.get(c.theme_id!) ?? 0) + 1);
  for (const n of notes) count.set(n.theme_id, (count.get(n.theme_id) ?? 0) + 1);
  // 点のあるテーマと、空でも「その他」（テーマを決めていない点の入り先・ドラッグで落とせる場所）
  const circles = packCircles(
    themes.filter((t) => count.get(t.id) || t.name === OTHER).map((t) => ({ id: t.id, name: t.name, n: count.get(t.id) ?? 0, at: t.cx === null || t.cy === null ? null : { x: t.cx, y: t.cy } })),
  );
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
      made: c.source === "wakeline",
      merged: mergedCount.get(c.id) ?? 0,
      noted: noted.has(ref("c", c.id)),
    })),
    ...notes.map((n) => ({
      ref: ref("n", n.id),
      kind: "note" as const,
      label: n.title || t("（題なし）"),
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
  const pinned = new Set([...convs.filter((c) => c.pinned).map((c) => ref("c", c.id)), ...notes.filter((n) => n.pinned).map((n) => ref("n", n.id))]);
  spread(nodes, circles, pinned);
  const present = new Set(nodes.map((n) => n.ref));
  for (const n of nodes) if (n.parent && !present.has(n.parent)) n.parent = null;
  // 地図に引く線は「答えになりそう」と「似ている」だけ
  const rels = ((await db.prepare("SELECT a, b, kind FROM note_rels WHERE kind IN ('解決の手がかり', '似たまとめ')").all()) as { a: number; b: number; kind: string }[])
    .map((r) => ({ a: ref("n", r.a), b: ref("n", r.b), kind: r.kind }))
    .filter((r) => present.has(r.a) && present.has(r.b));
  const clues: Record<string, { note: string; kind: string }[]> = {};
  for (const c of (await db.prepare("SELECT conv_id, note_id, kind FROM clues ORDER BY score DESC").all()) as { conv_id: number; note_id: number; kind: string }[]) {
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
 * 自分で動かした点（pinned）は動かさず、ほかの点のほうをよける。
 */
export function spread(nodes: { ref: string; theme: number; x: number; y: number }[], circles: { id: number; cx: number; cy: number; r: number }[], pinned: Set<string>): void {
  const GAP = 34;
  for (const c of circles) {
    const ns = nodes.filter((n) => n.theme === c.id);
    const free = ns.filter((n) => !pinned.has(n.ref));
    if (!free.length) continue;
    // 点の重心を円の中心にそろえてから広げる（片側に寄らないように）。動かした点がある円では、そのままの位置から離すだけ
    const keep = free.length < ns.length;
    const mx = keep ? c.cx : free.reduce((s, n) => s + n.x, 0) / free.length;
    const my = keep ? c.cy : free.reduce((s, n) => s + n.y, 0) / free.length;
    const maxd = Math.max(...free.map((n) => Math.hypot(n.x - mx, n.y - my)));
    const k = !keep && maxd > 0 ? Math.max(1, Math.min(3, (c.r * 0.7) / maxd)) : 1;
    const pts = ns.map((n) =>
      pinned.has(n.ref) ? { x: n.x, y: n.y, pin: true } : { x: c.cx + (n.x - mx) * k, y: c.cy + (n.y - my) * k, pin: false },
    );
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
          if (d >= GAP || (a.pin && b.pin)) continue;
          if (d < 0.01) {
            // まったく同じ位置：番号から決まる向きにずらす
            const ang = (i * 2.399 + j) % (2 * Math.PI);
            [dx, dy, d] = [Math.cos(ang), Math.sin(ang), 1];
          }
          // ふつうは半分ずつ、片方が動かした点なら、もう片方だけを押す
          const push = (GAP - d) / d / (a.pin || b.pin ? 1 : 2);
          if (!a.pin) {
            a.x -= dx * push;
            a.y -= dy * push;
          }
          if (!b.pin) {
            b.x += dx * push;
            b.y += dy * push;
          }
          moved = true;
        }
      for (const p of pts) {
        if (p.pin) continue;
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

/** 自動で並べるときの、テーマの円どうしのすきま */
const CIRCLE_GAP = 26;
/** 手で動かした円どうしは、縁が触れなければよい（ほんの少しだけあける） */
const TOUCH_GAP = 2;
const radiusOf = (n: number) => Math.round(46 + 30 * Math.sqrt(n));

/**
 * テーマの塊を並べる。自分で動かした円（at）はその位置に置き、ほかは大きいものから順に、重ならないよう渦巻き状に並べる。
 * 動かした円も、点が増えて大きくなり重なったときは、見せるときだけ押し離す。
 */
export function packCircles(themes: { id: number; name: string; n: number; at: { x: number; y: number } | null }[]) {
  const out: { id: number; name: string; n: number; cx: number; cy: number; r: number }[] = [];
  for (const t of themes) if (t.at) out.push({ id: t.id, name: t.name, n: t.n, cx: t.at.x, cy: t.at.y, r: radiusOf(t.n) });
  for (let it = 0; it < 100; it++) {
    let moved = false;
    for (let i = 0; i < out.length; i++)
      for (let j = i + 1; j < out.length; j++) {
        const a = out[i]!;
        const b = out[j]!;
        const need = a.r + b.r + TOUCH_GAP;
        let dx = b.cx - a.cx;
        let dy = b.cy - a.cy;
        let d = Math.hypot(dx, dy);
        if (d >= need - 1) continue; // 丸めの分はゆるす
        if (d < 0.01) [dx, dy, d] = [1, 0, 1];
        const push = (need - d) / 2 / d;
        a.cx -= dx * push;
        a.cy -= dy * push;
        b.cx += dx * push;
        b.cy += dy * push;
        moved = true;
      }
    if (!moved) break;
  }
  for (const o of out) [o.cx, o.cy] = [Math.round(o.cx), Math.round(o.cy)];
  const sorted = themes.filter((t) => !t.at).sort((a, b) => b.n - a.n || a.id - b.id);
  for (const t of sorted) {
    const r = radiusOf(t.n);
    const c = { id: t.id, name: t.name, n: t.n, r };
    if (!out.length) {
      out.push({ ...c, cx: 0, cy: 0 });
      continue;
    }
    for (let k = 1; k < 4000; k++) {
      const a = k * 0.35;
      const d = k * 2.2;
      const cx = Math.round(Math.cos(a) * d * 1.35);
      const cy = Math.round(Math.sin(a) * d);
      if (out.every((o) => Math.hypot(o.cx - cx, o.cy - cy) >= o.r + r + CIRCLE_GAP)) {
        out.push({ ...c, cx, cy });
        break;
      }
    }
  }
  return out;
}

/* ───────── 地図の直し（すべて元に戻せる・記録に残す） ───────── */

async function logOp(db: DB, kind: string, target: string, before: unknown): Promise<number> {
  return Number((await db.prepare("INSERT INTO ops(kind, target, before, at) VALUES (?, ?, ?, ?)").run(kind, target, JSON.stringify(before), nowIso())).lastInsertRowid);
}

async function convRow(db: DB, r: string): Promise<ConvRow> {
  const p = parseRef(r);
  if (!p || p.kind !== "c") throw new UserError(t("聞いたことを選んでください。"));
  const c = (await db.prepare("SELECT * FROM convs WHERE id = ?").get(p.id)) as ConvRow | undefined;
  if (!c) throw new UserError(t("聞いたことが見つかりません。"));
  return c;
}

export class UserError extends Error {}

export async function recordImport(db: DB, convRef: string): Promise<number> {
  return await logOp(db, "import", convRef, {});
}

export async function merge(db: DB, from: string, to: string): Promise<number> {
  if (from === to) throw new UserError(t("ちがう聞いたことを選んでください。"));
  const a = await convRow(db, from);
  const b = await convRow(db, to);
  if (a.merged_into || b.merged_into) throw new UserError(t("まとめた聞いたことは選べません。"));
  await db.prepare("UPDATE convs SET merged_into = ? WHERE id = ?").run(b.id, a.id);
  await logReaction(db, { stype: "map", target: from, reaction: "merge", userText: to });
  return await logOp(db, "merge", from, { into: to });
}

export async function hide(db: DB, r: string): Promise<number> {
  const c = await convRow(db, r);
  await db.prepare("UPDATE convs SET hidden = 1 WHERE id = ?").run(c.id);
  await logReaction(db, { stype: "map", target: r, reaction: "hide" });
  return await logOp(db, "hide", r, {});
}

async function getParent(db: DB, r: string): Promise<string | null> {
  const p = parseRef(r);
  if (!p) throw new UserError(t("ノードが見つかりません。"));
  const row = (await db.prepare(`SELECT parent FROM ${p.kind === "c" ? "convs" : "notes"} WHERE id = ?`).get(p.id)) as { parent: string | null } | undefined;
  if (!row) throw new UserError(t("ノードが見つかりません。"));
  return row.parent;
}

async function setParent(db: DB, r: string, parent: string | null): Promise<void> {
  const p = parseRef(r)!;
  await db.prepare(`UPDATE ${p.kind === "c" ? "convs" : "notes"} SET parent = ? WHERE id = ?`).run(parent, p.id);
}

export async function chooseParent(db: DB, r: string, parent: string | null): Promise<number> {
  const before = await getParent(db, r);
  if (parent) {
    if (parent === r) throw new UserError(t("自分自身は親にできません。"));
    await getParent(db, parent);
    // 自分の子孫は親にできない
    for (let x: string | null = parent, i = 0; x && i < 50; i++) {
      x = await getParent(db, x);
      if (x === r) throw new UserError(t("自分の子孫は親にできません。"));
    }
  }
  await setParent(db, r, parent);
  await logReaction(db, { stype: "map", target: r, reaction: parent ? "parent" : "unparent", userText: parent ?? "" });
  return await logOp(db, "parent", r, { parent: before });
}

export async function fold(db: DB, r: string, folded: boolean): Promise<void> {
  const p = parseRef(r);
  if (!p) throw new UserError(t("ノードが見つかりません。"));
  await db.prepare(`UPDATE ${p.kind === "c" ? "convs" : "notes"} SET folded = ? WHERE id = ?`).run(folded ? 1 : 0, p.id);
}

/* ───────── 点を手で動かす ───────── */

type Circle = { id: number; cx: number; cy: number; r: number };
const tableOf = (r: string) => {
  const p = parseRef(r);
  if (!p) throw new UserError(t("ノードが見つかりません。"));
  return { table: p.kind === "c" ? "convs" : "notes", id: p.id };
};

/** 地図の座標を、テーマの円の中の相対位置（mapView の at の逆）にする。縁に近すぎれば内側へ寄せる */
function relIn(c: Circle, x: number, y: number) {
  let dx = (x - c.cx) / (c.r * 0.9);
  let dy = (y - c.cy) / (c.r * 0.9);
  const d = Math.hypot(dx, dy);
  const lim = 0.8 / 0.9;
  if (d > lim) [dx, dy] = [(dx * lim) / d, (dy * lim) / d];
  return { x: dx, y: dy };
}

async function setPos(db: DB, r: string, p: { x: number; y: number }): Promise<void> {
  const t = tableOf(r);
  await db.prepare(`UPDATE ${t.table} SET x = ?, y = ?, pinned = 1 WHERE id = ?`).run(p.x, p.y, t.id);
}

/** テーマの円の点を、いま見えている位置のまま止める（1つ動かしたとき、ほかの点が並べ直されて動かないように） */
async function freeze(db: DB, view: Awaited<ReturnType<typeof mapView>>, c: Circle): Promise<void> {
  for (const n of view.nodes) if (n.theme === c.id) await setPos(db, n.ref, relIn(c, n.x, n.y));
}

/** 落とした先を確かめる（themeId を省くと、点がいまいるテーマ） */
async function dropTarget(db: DB, r: string, themeId: number | null, x: number, y: number) {
  const view = await mapView(db);
  const n = view.nodes.find((v) => v.ref === r);
  if (!n) throw new UserError(t("ノードが見つかりません。"));
  const from = view.themes.find((t) => t.id === n.theme)!;
  const to = view.themes.find((t) => t.id === (themeId ?? n.theme));
  if (!to) throw new UserError(t("テーマが見つかりません。"));
  if (!Number.isFinite(x) || !Number.isFinite(y) || Math.hypot(x - to.cx, y - to.cy) > to.r) throw new UserError(t("テーマの円の中に置いてください。"));
  return { view, n, from, to };
}

/** 同じテーマの円の中で点を動かす（x, y は地図の座標） */
export async function moveNode(db: DB, r: string, x: number, y: number): Promise<void> {
  const { view, from } = await dropTarget(db, r, null, x, y);
  await db.tx(async () => {
    await freeze(db, view, from);
    await setPos(db, r, relIn(from, x, y));
  });
}

/** ほかのテーマの円へ点を移す（確かめたあとで呼ぶ）。元に戻せる */
export async function moveToTheme(db: DB, r: string, themeId: number, x: number, y: number): Promise<number> {
  const { view, n, from, to } = await dropTarget(db, r, themeId, x, y);
  if (from.id === to.id) throw new UserError(t("同じテーマの中です。"));
  const before = { theme: from.id, ...relIn(from, n.x, n.y) };
  const table = tableOf(r);
  await db.tx(async () => {
    await freeze(db, view, from);
    await freeze(db, view, to);
    await db.prepare(`UPDATE ${table.table} SET theme_id = ? WHERE id = ?`).run(to.id, table.id);
    await setPos(db, r, relIn(to, x, y));
  });
  await logReaction(db, { stype: "map", target: r, reaction: "theme", userText: String(to.id) });
  return await logOp(db, "theme", r, before);
}

/**
 * テーマの円ごと動かす（cx, cy は地図の座標）。ほかの円と重なる位置には置けない。
 * ほかの円は、いま見えている位置のまま止める（1つ動かしたとき、ほかが並べ直されて動かないように）。
 */
export async function moveTheme(db: DB, themeId: number, cx: number, cy: number): Promise<void> {
  const view = await mapView(db);
  const c = view.themes.find((t) => t.id === themeId);
  if (!c) throw new UserError(t("テーマが見つかりません。"));
  if (!Number.isFinite(cx) || !Number.isFinite(cy)) throw new UserError(t("位置が正しくありません。"));
  const [x, y] = [Math.round(cx), Math.round(cy)];
  // 丸めの分だけ 1 ゆるめる
  if (view.themes.some((o) => o.id !== themeId && Math.hypot(o.cx - x, o.cy - y) < o.r + c.r + TOUCH_GAP - 1)) throw new UserError(t("ほかのテーマと重なります。"));
  const set = db.prepare("UPDATE themes SET cx = ?, cy = ? WHERE id = ?");
  await db.tx(async () => {
    for (const o of view.themes) await set.run(o.cx, o.cy, o.id);
    await set.run(x, y, themeId);
  });
}

export async function undo(db: DB, opId: number): Promise<void> {
  const op = (await db.prepare("SELECT * FROM ops WHERE id = ? AND undone = 0").get(opId)) as { kind: string; target: string; before: string } | undefined;
  if (!op) throw new UserError(t("元に戻せるものがありません。"));
  const before = JSON.parse(op.before);
  const p = parseRef(op.target)!;
  if (op.kind === "merge") (await db.prepare("UPDATE convs SET merged_into = NULL WHERE id = ?").run(p.id));
  else if (op.kind === "hide") (await db.prepare("UPDATE convs SET hidden = 0 WHERE id = ?").run(p.id));
  else if (op.kind === "parent") await setParent(db, op.target, before.parent ?? null);
  else if (op.kind === "import") await deleteConvs(db, [p.id]);
  else if (op.kind === "theme") {
    const t = tableOf(op.target);
    await db.prepare(`UPDATE ${t.table} SET theme_id = ? WHERE id = ?`).run(before.theme, t.id);
    await setPos(db, op.target, before);
  }
  await db.prepare("UPDATE ops SET undone = 1 WHERE id = ?").run(opId);
  await logReaction(db, { stype: "map", target: op.target, reaction: `undo-${op.kind}` });
}
