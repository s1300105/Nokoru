import type { DB } from "../db.js";
import { getKind, OTHER_SLOT, slotLabel } from "../kinds.js";
import type { LinkType } from "../engine/schema.js";

/** 画面のためのデータの読み出し */

export interface PartView {
  id: number;
  text: string;
  unverified: boolean;
  /** どの AI か（本人が書き足したものは self） */
  source: string;
  createdOn: string;
  nodeId: number | null;
  slot: string | null;
  aiNodeId: number | null;
  aiSlot: string | null;
  placedBy: "ai" | "user" | null;
  /** 後の部品で内容が変わった（その部品の文面） */
  supersededBy: string | null;
}

export interface SlotView {
  id: string;
  label: string;
  ask: string;
  required: boolean;
  parts: PartView[];
  reasks: { question: string; onDate: string }[];
  nextQuestion: string | null;
}

export interface EdgeView {
  id: number;
  otherId: number;
  otherTitle: string;
  otherKind: string;
  type: LinkType;
  status: "proposed" | "confirmed";
  /** out: このノード → 相手 / in: 相手 → このノード */
  direction: "out" | "in";
  aiType: LinkType | null;
}

export interface NodeView {
  id: number;
  kind: string;
  title: string;
  mountain: { id: number; name: string; namedByUser: boolean };
  starred: boolean;
  ownSummary: string;
  createdOn: string;
  touchedOn: string;
  /** 自分で組む対象（星か聞き直しがある） */
  isTarget: boolean;
  slots: SlotView[];
  /** 未整理の部品（AI はこのノードに入れる案を出した） */
  kit: PartView[];
  sources: string[];
  edges: EdgeView[];
  /** 本人が置いた部品と AI の組み方の比較 */
  diff: { same: number; differ: { part: PartView; aiSlotLabel: string; userSlotLabel: string; userNodeTitle: string | null }[] };
}

const PART_COLS = `p.id, p.text, p.unverified, p.source, p.created_on, p.node_id, p.slot, p.ai_node_id, p.ai_slot, p.placed_by,
  (SELECT s.text FROM parts s WHERE s.id = p.superseded_by) AS superseded_text`;

function toPart(r: any): PartView {
  return {
    id: r.id,
    text: r.text,
    unverified: r.unverified === 1,
    source: r.source,
    createdOn: r.created_on,
    nodeId: r.node_id,
    slot: r.slot,
    aiNodeId: r.ai_node_id,
    aiSlot: r.ai_slot,
    placedBy: r.placed_by,
    supersededBy: r.superseded_text,
  };
}

export function isTarget(db: DB, nodeId: number): boolean {
  const r = db
    .prepare(`SELECT (starred = 1 OR EXISTS (SELECT 1 FROM reasks r WHERE r.node_id = nodes.id)) AS t FROM nodes WHERE id = ?`)
    .get(nodeId) as { t: number } | undefined;
  return r?.t === 1;
}

export function nodeExists(db: DB, nodeId: number): boolean {
  return db.prepare(`SELECT 1 FROM nodes WHERE id = ?`).get(nodeId) !== undefined;
}

export function getNode(db: DB, id: number): NodeView | undefined {
  const n = db
    .prepare(
      `SELECT n.*, m.name AS m_name, m.named_by_user AS m_named FROM nodes n JOIN mountains m ON m.id = n.mountain_id WHERE n.id = ?`,
    )
    .get(id) as any;
  if (!n) return undefined;
  const kind = getKind(n.kind);
  const placed = (db.prepare(`SELECT ${PART_COLS} FROM parts p WHERE p.node_id = ? ORDER BY p.id`).all(id) as any[]).map(toPart);
  const kit = (
    db.prepare(`SELECT ${PART_COLS} FROM parts p WHERE p.node_id IS NULL AND p.ai_node_id = ? ORDER BY p.id`).all(id) as any[]
  ).map(toPart);
  const reasks = db.prepare(`SELECT slot, question, on_date FROM reasks WHERE node_id = ? ORDER BY id`).all(id) as any[];
  const nextQs = new Map(
    (db.prepare(`SELECT slot, question FROM next_questions WHERE node_id = ?`).all(id) as any[]).map((r) => [r.slot, r.question]),
  );

  const slots: SlotView[] = (kind?.slots ?? []).map((s) => {
    const parts = placed.filter((p) => p.slot === s.id);
    const hasAny = parts.some((p) => !p.supersededBy) || kit.some((p) => p.aiSlot === s.id && !p.supersededBy);
    return {
      id: s.id,
      label: s.label,
      ask: s.ask,
      required: s.required,
      parts,
      reasks: reasks.filter((r) => r.slot === s.id).map((r) => ({ question: r.question, onDate: r.on_date })),
      nextQuestion: hasAny || s.id === OTHER_SLOT ? null : (nextQs.get(s.id) ?? null),
    };
  });

  // 本人が置いた部品（このノードに AI が入れる案を出したもの）を、AI の組み方と比べる
  const userPlaced = (
    db.prepare(`SELECT ${PART_COLS} FROM parts p WHERE p.ai_node_id = ? AND p.placed_by = 'user'`).all(id) as any[]
  ).map(toPart);
  const differ = userPlaced
    .filter((p) => p.nodeId !== p.aiNodeId || p.slot !== p.aiSlot)
    .map((p) => ({
      part: p,
      aiSlotLabel: slotLabel(n.kind, p.aiSlot ?? ""),
      userNodeTitle:
        p.nodeId !== id ? ((db.prepare(`SELECT title FROM nodes WHERE id = ?`).get(p.nodeId) as any)?.title ?? null) : null,
      userSlotLabel:
        p.nodeId === id
          ? slotLabel(n.kind, p.slot ?? "")
          : slotLabel((db.prepare(`SELECT kind FROM nodes WHERE id = ?`).get(p.nodeId) as any)?.kind ?? "", p.slot ?? ""),
    }));

  const sources = [
    ...new Set(
      (
        db
          .prepare(`SELECT DISTINCT source FROM parts WHERE (node_id = ? OR ai_node_id = ?) AND source != 'self' ORDER BY id`)
          .all(id, id) as any[]
      ).map((r) => r.source as string),
    ),
  ];

  return {
    id: n.id,
    kind: n.kind,
    title: n.title,
    mountain: { id: n.mountain_id, name: n.m_name, namedByUser: n.m_named === 1 },
    starred: n.starred === 1,
    ownSummary: n.own_summary,
    createdOn: n.created_on,
    touchedOn: n.touched_on,
    isTarget: n.starred === 1 || reasks.length > 0,
    slots,
    kit,
    sources,
    edges: getEdges(db, id),
    diff: { same: userPlaced.length - differ.length, differ },
  };
}

export function getEdges(db: DB, nodeId: number): EdgeView[] {
  const rows = db
    .prepare(
      `SELECT e.id, e.a_id, e.b_id, e.type, e.status, e.ai_type, o.id AS other_id, o.title AS other_title, o.kind AS other_kind
         FROM edges e JOIN nodes o ON o.id = CASE WHEN e.a_id = ? THEN e.b_id ELSE e.a_id END
        WHERE (e.a_id = ? OR e.b_id = ?) AND e.status != 'rejected' ORDER BY e.status = 'proposed' DESC, e.id`,
    )
    .all(nodeId, nodeId, nodeId) as any[];
  return rows.map((r) => ({
    id: r.id,
    otherId: r.other_id,
    otherTitle: r.other_title,
    otherKind: r.other_kind,
    type: r.type,
    status: r.status,
    direction: r.a_id === nodeId ? "out" : "in",
    aiType: r.ai_type,
  }));
}

// ── 日ごとの画面：今日、どのノードの何が増え、何が変わったか ──

export interface DayNode {
  id: number;
  kind: string;
  title: string;
  isNew: boolean;
  becameTarget: boolean;
  isTarget: boolean;
  starred: boolean;
  /** 枠に入った部品 */
  added: { slotLabel: string; text: string; unverified: boolean }[];
  /** 未整理に入った部品 */
  kitAdded: { text: string; unverified: boolean }[];
  /** 今も未整理に残っている数 */
  kitNow: number;
  changed: { slotLabel: string; before: string; after: string }[];
  reasks: { slotLabel: string; question: string; firstOn: string | null }[];
  /** まだ聞いていない枠（今の状態） */
  empty: { slotLabel: string; required: boolean; question: string | null }[];
  /** この会話で出た線の候補 */
  links: { edgeId: number; otherTitle: string; otherId: number; type: LinkType; status: string; direction: "out" | "in" }[];
}

export interface DayConversation {
  id: number;
  source: string;
  title: string;
  realQuestion: string;
  shift: string;
  truncated: boolean;
  keptRatio: number;
  flaggedWrong: boolean;
  createdAt: string;
  nodes: DayNode[];
}

export function getDay(db: DB, date: string): DayConversation[] {
  const convs = db.prepare(`SELECT * FROM conversations WHERE created_on = ? ORDER BY id`).all(date) as any[];
  return convs.map((c) => {
    const touched = db
      .prepare(
        `SELECT cn.node_id, cn.is_new, cn.became_target, n.kind, n.title, n.starred,
                (n.starred = 1 OR EXISTS (SELECT 1 FROM reasks r WHERE r.node_id = n.id)) AS target
           FROM conversation_nodes cn JOIN nodes n ON n.id = cn.node_id
          WHERE cn.conversation_id = ? ORDER BY cn.is_new DESC, n.id`,
      )
      .all(c.id) as any[];
    // 1本の線は、会話の中で最初に出てくるノードの下にだけ出す（両端のノードに同じ線が2回並ばないように）
    const seenEdges = new Set<number>();
    const nodes: DayNode[] = touched.map((t) => {
      const parts = db
        .prepare(`SELECT ${PART_COLS} FROM parts p WHERE p.conversation_id = ? AND p.ai_node_id = ? ORDER BY p.id`)
        .all(c.id, t.node_id) as any[];
      const changed = db
        .prepare(
          `SELECT old.text AS before, old.slot AS old_slot, old.ai_slot AS old_ai_slot, new.text AS after
             FROM parts new JOIN parts old ON old.superseded_by = new.id
            WHERE new.conversation_id = ? AND new.ai_node_id = ?`,
        )
        .all(c.id, t.node_id) as any[];
      const reasks = db
        .prepare(
          `SELECT r.slot, r.question,
                  (SELECT MIN(p.created_on) FROM parts p WHERE (p.node_id = r.node_id AND p.slot = r.slot) OR (p.ai_node_id = r.node_id AND p.ai_slot = r.slot)) AS first_on
             FROM reasks r WHERE r.conversation_id = ? AND r.node_id = ? ORDER BY r.id`,
        )
        .all(c.id, t.node_id) as any[];
      const view = getNode(db, t.node_id)!;
      const links = db
        .prepare(
          `SELECT e.id, e.a_id, e.type, e.status, o.id AS other_id, o.title AS other_title
             FROM edges e JOIN nodes o ON o.id = CASE WHEN e.a_id = ? THEN e.b_id ELSE e.a_id END
            WHERE e.conversation_id = ? AND (e.a_id = ? OR e.b_id = ?) AND e.status != 'rejected'`,
        )
        .all(t.node_id, c.id, t.node_id, t.node_id)
        .filter((l: any) => !seenEdges.has(l.id)) as any[];
      links.forEach((l) => seenEdges.add(l.id));
      return {
        id: t.node_id,
        kind: t.kind,
        title: t.title,
        isNew: t.is_new === 1,
        becameTarget: t.became_target === 1,
        isTarget: t.target === 1,
        starred: t.starred === 1,
        added: parts
          .filter((p) => p.node_id !== null || p.placed_by !== null)
          .map((p) => ({ slotLabel: slotLabel(t.kind, p.ai_slot), text: p.text, unverified: p.unverified === 1 })),
        kitAdded: parts.filter((p) => p.node_id === null && p.placed_by === null).map((p) => ({ text: p.text, unverified: p.unverified === 1 })),
        kitNow: view.kit.length,
        changed: changed.map((r) => ({ slotLabel: slotLabel(t.kind, r.old_slot ?? r.old_ai_slot), before: r.before, after: r.after })),
        reasks: reasks.map((r) => ({ slotLabel: slotLabel(t.kind, r.slot), question: r.question, firstOn: r.first_on })),
        // 未整理の部品が残っている間は、どの枠が空くかはまだ決まらない（AIの置き場所を明かさないためにも出さない）
        empty: view.kit.length
          ? []
          : view.slots
              .filter((s) => s.id !== OTHER_SLOT && !s.parts.some((p) => !p.supersededBy))
              .map((s) => ({ slotLabel: s.label, required: s.required, question: s.nextQuestion })),
        links: links.map((l) => ({
          edgeId: l.id,
          otherTitle: l.other_title,
          otherId: l.other_id,
          type: l.type,
          status: l.status,
          direction: l.a_id === t.node_id ? "out" : "in",
        })),
      };
    });
    return {
      id: c.id,
      source: c.source,
      title: c.title,
      realQuestion: c.real_question,
      shift: c.shift,
      truncated: c.truncated === 1,
      keptRatio: c.kept_ratio,
      flaggedWrong: c.flagged_wrong === 1,
      createdAt: c.created_at,
      nodes,
    };
  });
}

// ── 整理と一覧 ──

/** 整理を待っているものの数（未整理の部品と、確かめていない線の候補） */
export function pendingCount(db: DB): number {
  const r = db
    .prepare(
      `SELECT (SELECT COUNT(*) FROM parts WHERE node_id IS NULL AND ai_node_id IS NOT NULL AND superseded_by IS NULL)
            + (SELECT COUNT(*) FROM edges WHERE status = 'proposed') AS c`,
    )
    .get() as { c: number };
  return r.c;
}

export interface OrganizeView {
  kitNodes: { id: number; kind: string; title: string; kit: number; starred: boolean; reasked: boolean }[];
  proposed: { edgeId: number; aId: number; aTitle: string; bId: number; bTitle: string; type: LinkType }[];
  targets: { id: number; kind: string; title: string; starred: boolean; reasks: number; ownSummary: string }[];
}

export function getOrganize(db: DB): OrganizeView {
  const kitNodes = (
    db
      .prepare(
        `SELECT n.id, n.kind, n.title, n.starred, COUNT(p.id) AS kit,
                EXISTS (SELECT 1 FROM reasks r WHERE r.node_id = n.id) AS reasked
           FROM parts p JOIN nodes n ON n.id = p.ai_node_id
          WHERE p.node_id IS NULL AND p.superseded_by IS NULL
          GROUP BY n.id ORDER BY MAX(p.id) DESC`,
      )
      .all() as any[]
  ).map((r) => ({ id: r.id, kind: r.kind, title: r.title, kit: r.kit, starred: r.starred === 1, reasked: r.reasked === 1 }));
  const proposed = (
    db
      .prepare(
        `SELECT e.id, e.type, a.id AS a_id, a.title AS a_title, b.id AS b_id, b.title AS b_title
           FROM edges e JOIN nodes a ON a.id = e.a_id JOIN nodes b ON b.id = e.b_id
          WHERE e.status = 'proposed' ORDER BY e.id DESC`,
      )
      .all() as any[]
  ).map((r) => ({ edgeId: r.id, aId: r.a_id, aTitle: r.a_title, bId: r.b_id, bTitle: r.b_title, type: r.type }));
  const targets = (
    db
      .prepare(
        `SELECT n.id, n.kind, n.title, n.starred, n.own_summary, (SELECT COUNT(*) FROM reasks r WHERE r.node_id = n.id) AS reasks
           FROM nodes n WHERE n.starred = 1 OR EXISTS (SELECT 1 FROM reasks r WHERE r.node_id = n.id)
          ORDER BY n.touched_on DESC, n.id DESC`,
      )
      .all() as any[]
  ).map((r) => ({ id: r.id, kind: r.kind, title: r.title, starred: r.starred === 1, reasks: r.reasks, ownSummary: r.own_summary }));
  return { kitNodes, proposed, targets };
}

export interface MountainList {
  id: number;
  name: string;
  namedByUser: boolean;
  nodes: { id: number; kind: string; title: string; touchedOn: string; starred: boolean; reasks: number }[];
}

/** 山ごとのノードの一覧（地図の下に出す。最近触れた山から） */
export function listMountains(db: DB): MountainList[] {
  const mountains = db.prepare(`SELECT id, name, named_by_user FROM mountains`).all() as any[];
  const nodes = db
    .prepare(
      `SELECT n.id, n.kind, n.title, n.touched_on, n.starred, n.mountain_id,
              (SELECT COUNT(*) FROM reasks r WHERE r.node_id = n.id) AS reasks
         FROM nodes n ORDER BY n.touched_on DESC, n.id DESC`,
    )
    .all() as any[];
  return mountains
    .map((m) => ({
      id: m.id,
      name: m.name,
      namedByUser: m.named_by_user === 1,
      nodes: nodes
        .filter((n) => n.mountain_id === m.id)
        .map((n) => ({ id: n.id, kind: n.kind, title: n.title, touchedOn: n.touched_on, starred: n.starred === 1, reasks: n.reasks })),
    }))
    .filter((m) => m.nodes.length)
    .sort((a, b) => (a.nodes[0].touchedOn < b.nodes[0].touchedOn ? 1 : a.nodes[0].touchedOn > b.nodes[0].touchedOn ? -1 : a.id - b.id));
}
