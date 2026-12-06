import type { DB } from "../db.js";
import { LINK_TYPES, type LinkType } from "../engine/schema.js";
import { unplaceAiParts } from "../ingest.js";
import { getKind, slotOf } from "../kinds.js";
import { charCount } from "../text.js";
import { isTarget } from "./read.js";

/** 画面からの書き込み。整理の操作はすべて events に残す（AI の案と本人の結果の差を後で使うため） */

export type EventKind =
  | "place" // 部品を枠に置いた・動かした・未整理に戻した
  | "auto" // おまかせ（AI の組み方のまま置いた）
  | "star"
  | "own_summary"
  | "add_part"
  | "edge_confirm"
  | "edge_change"
  | "edge_reverse"
  | "edge_reject"
  | "edge_create"
  | "node_open"
  | "slot_reveal"
  | "brief_copy"
  | "question_copy"
  | "mountain_rename"
  | "flag";

export function logEvent(
  db: DB,
  kind: EventKind,
  date: string,
  ref: { nodeId?: number | null; partId?: number | null; edgeId?: number | null; detail?: Record<string, unknown> } = {},
): void {
  db.prepare(
    `INSERT INTO events (kind, node_id, part_id, edge_id, detail, on_date, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(kind, ref.nodeId ?? null, ref.partId ?? null, ref.edgeId ?? null, JSON.stringify(ref.detail ?? {}), date, new Date().toISOString());
}

export class InputError extends Error {}

function touch(db: DB, nodeId: number, date: string) {
  db.prepare(`UPDATE nodes SET touched_on = ? WHERE id = ? AND touched_on < ?`).run(date, nodeId, date);
}

/**
 * 置く：部品を枠に入れる（nodeId と slot が null なら未整理に戻す）。
 * 未整理に戻せるのは、AI が案を出した部品だけ（本人が書き足した部品は戻す先がない）。
 */
export function placePart(db: DB, partId: number, to: { nodeId: number; slot: string } | null, date: string): void {
  const p = db.prepare(`SELECT id, node_id, slot, ai_node_id, ai_slot, placed_by FROM parts WHERE id = ?`).get(partId) as any;
  if (!p) throw new InputError("部品が見つかりません");
  if (to) {
    const node = db.prepare(`SELECT kind FROM nodes WHERE id = ?`).get(to.nodeId) as { kind: string } | undefined;
    if (!node || !slotOf(node.kind, to.slot)) throw new InputError("入れる枠が見つかりません");
  } else if (p.ai_node_id === null) {
    throw new InputError("自分で書き足した部品は、未整理には戻せません");
  }
  db.transaction(() => {
    db.prepare(`UPDATE parts SET node_id = ?, slot = ?, placed_by = ? WHERE id = ?`).run(
      to?.nodeId ?? null,
      to?.slot ?? null,
      to ? "user" : null,
      partId,
    );
    logEvent(db, "place", date, {
      nodeId: to?.nodeId ?? p.ai_node_id,
      partId,
      detail: {
        from: p.node_id === null ? null : { node: p.node_id, slot: p.slot },
        to: to ? { node: to.nodeId, slot: to.slot } : null,
        ai: p.ai_node_id === null ? null : { node: p.ai_node_id, slot: p.ai_slot },
      },
    });
    touch(db, to?.nodeId ?? p.ai_node_id, date);
  })();
}

/** おまかせ：未整理の部品を、AI の組み方のまま枠に置く */
export function autoPlace(db: DB, nodeId: number, date: string): number {
  return db.transaction(() => {
    const n = db
      .prepare(`UPDATE parts SET node_id = ai_node_id, slot = ai_slot, placed_by = 'ai' WHERE node_id IS NULL AND ai_node_id = ?`)
      .run(nodeId).changes;
    if (n) logEvent(db, "auto", date, { nodeId, detail: { count: n } });
    return n;
  })();
}

/**
 * 星を付ける・外す。星を付けて初めて「自分で組む対象」になったら、AI が置いた部品を未整理に戻す。
 */
export function toggleStar(db: DB, nodeId: number, date: string): { starred: boolean; moved: number } {
  return db.transaction(() => {
    const row = db.prepare(`SELECT starred FROM nodes WHERE id = ?`).get(nodeId) as { starred: number } | undefined;
    if (!row) throw new InputError("ノードが見つかりません");
    const starred = row.starred !== 1;
    const wasTarget = isTarget(db, nodeId);
    db.prepare(`UPDATE nodes SET starred = ? WHERE id = ?`).run(starred ? 1 : 0, nodeId);
    const moved = starred && !wasTarget ? unplaceAiParts(db, nodeId) : 0;
    logEvent(db, "star", date, { nodeId, detail: { starred, moved } });
    return { starred, moved };
  })();
}

export const OWN_SUMMARY_MAX = 80;

/** 一言でまとめる：結論を自分の言葉で1行書く */
export function setOwnSummary(db: DB, nodeId: number, text: string, date: string): string {
  const line = text.replace(/\s+/gu, " ").trim();
  if (charCount(line) > OWN_SUMMARY_MAX) throw new InputError(`${OWN_SUMMARY_MAX}字以内で書いてください`);
  const before = db.prepare(`SELECT own_summary FROM nodes WHERE id = ?`).get(nodeId) as { own_summary: string } | undefined;
  if (!before) throw new InputError("ノードが見つかりません");
  db.transaction(() => {
    db.prepare(`UPDATE nodes SET own_summary = ? WHERE id = ?`).run(line, nodeId);
    logEvent(db, "own_summary", date, { nodeId, detail: { before: before.own_summary, after: line } });
    touch(db, nodeId, date);
  })();
  return line;
}

export const PART_MAX = 80;

/** 部品の手動追加 */
export function addPart(db: DB, nodeId: number, slot: string, text: string, date: string): number {
  const node = db.prepare(`SELECT kind FROM nodes WHERE id = ?`).get(nodeId) as { kind: string } | undefined;
  if (!node || !slotOf(node.kind, slot)) throw new InputError("入れる枠が見つかりません");
  const line = text.replace(/\s+/gu, " ").trim();
  if (!line) throw new InputError("中身を書いてください");
  if (charCount(line) > PART_MAX) throw new InputError(`${PART_MAX}字以内で書いてください`);
  return db.transaction(() => {
    const id = Number(
      db
        .prepare(
          `INSERT INTO parts (text, unverified, source, node_id, slot, placed_by, created_on, created_at) VALUES (?, 0, 'self', ?, ?, 'user', ?, ?)`,
        )
        .run(line, nodeId, slot, date, new Date().toISOString()).lastInsertRowid,
    );
    db.prepare(`DELETE FROM next_questions WHERE node_id = ? AND slot = ?`).run(nodeId, slot);
    logEvent(db, "add_part", date, { nodeId, partId: id, detail: { slot } });
    touch(db, nodeId, date);
    return id;
  })();
}

// ── 線 ──

function isLinkType(t: unknown): t is LinkType {
  return typeof t === "string" && (LINK_TYPES as readonly string[]).includes(t);
}

/** つなぐ：線の種類を1タップで選ぶ（候補を確かめる、または確かめ済みの線を付け替える） */
export function setEdgeType(db: DB, edgeId: number, type: unknown, date: string): void {
  if (!isLinkType(type)) throw new InputError("線の種類が正しくありません");
  const e = db.prepare(`SELECT status, type, ai_type, a_id FROM edges WHERE id = ?`).get(edgeId) as any;
  if (!e || e.status === "rejected") throw new InputError("線が見つかりません");
  db.transaction(() => {
    db.prepare(`UPDATE edges SET type = ?, status = 'confirmed', updated_at = ? WHERE id = ?`).run(type, new Date().toISOString(), edgeId);
    logEvent(db, e.status === "proposed" ? "edge_confirm" : "edge_change", date, {
      nodeId: e.a_id,
      edgeId,
      detail: { before: e.status === "proposed" ? null : e.type, after: type, ai: e.ai_type },
    });
  })();
}

/** 線の向きを逆にする（前提・具体例の読み方が逆だったとき） */
export function reverseEdge(db: DB, edgeId: number, date: string): void {
  const e = db.prepare(`SELECT a_id, b_id, status FROM edges WHERE id = ?`).get(edgeId) as any;
  if (!e || e.status === "rejected") throw new InputError("線が見つかりません");
  db.transaction(() => {
    db.prepare(`UPDATE edges SET a_id = ?, b_id = ?, status = 'confirmed', updated_at = ? WHERE id = ?`).run(
      e.b_id,
      e.a_id,
      new Date().toISOString(),
      edgeId,
    );
    logEvent(db, "edge_reverse", date, { nodeId: e.a_id, edgeId });
  })();
}

/** 関係なし：候補を断る、または確かめ済みの線を外す（同じ2つの間には二度と候補を出さない） */
export function rejectEdge(db: DB, edgeId: number, date: string): void {
  const e = db.prepare(`SELECT status, type, ai_type, a_id FROM edges WHERE id = ?`).get(edgeId) as any;
  if (!e || e.status === "rejected") throw new InputError("線が見つかりません");
  db.transaction(() => {
    db.prepare(`UPDATE edges SET status = 'rejected', updated_at = ? WHERE id = ?`).run(new Date().toISOString(), edgeId);
    logEvent(db, "edge_reject", date, { nodeId: e.a_id, edgeId, detail: { was: e.status, type: e.type, ai: e.ai_type } });
  })();
}

/** 本人が線を引く（同じ2つの間に線があれば、それを付け替える） */
export function createEdge(db: DB, aId: number, bId: number, type: unknown, date: string): number {
  if (!isLinkType(type)) throw new InputError("線の種類が正しくありません");
  if (aId === bId) throw new InputError("同じノードどうしはつなげません");
  const both = db.prepare(`SELECT COUNT(*) AS c FROM nodes WHERE id IN (?, ?)`).get(aId, bId) as { c: number };
  if (both.c !== 2) throw new InputError("ノードが見つかりません");
  const existing = db
    .prepare(`SELECT id FROM edges WHERE (a_id = ? AND b_id = ?) OR (a_id = ? AND b_id = ?)`)
    .get(aId, bId, bId, aId) as { id: number } | undefined;
  const now = new Date().toISOString();
  return db.transaction(() => {
    let id: number;
    if (existing) {
      db.prepare(`UPDATE edges SET a_id = ?, b_id = ?, type = ?, status = 'confirmed', updated_at = ? WHERE id = ?`).run(
        aId,
        bId,
        type,
        now,
        existing.id,
      );
      id = existing.id;
    } else {
      id = Number(
        db
          .prepare(
            `INSERT INTO edges (a_id, b_id, type, status, ai_type, created_by, created_at, updated_at) VALUES (?, ?, ?, 'confirmed', NULL, 'user', ?, ?)`,
          )
          .run(aId, bId, type, now, now).lastInsertRowid,
      );
    }
    logEvent(db, "edge_create", date, { nodeId: aId, edgeId: id, detail: { a: aId, b: bId, type } });
    return id;
  })();
}

// ── 山・会話 ──

export const MOUNTAIN_NAME_MAX = 20;

/** 山に名前を付ける */
export function renameMountain(db: DB, mountainId: number, name: string, date: string): string {
  const line = name.replace(/\s+/gu, " ").trim();
  if (!line) throw new InputError("名前を書いてください");
  if (charCount(line) > MOUNTAIN_NAME_MAX) throw new InputError(`${MOUNTAIN_NAME_MAX}字以内で書いてください`);
  const before = db.prepare(`SELECT name FROM mountains WHERE id = ?`).get(mountainId) as { name: string } | undefined;
  if (!before) throw new InputError("山が見つかりません");
  db.transaction(() => {
    db.prepare(`UPDATE mountains SET name = ?, named_by_user = 1 WHERE id = ?`).run(line, mountainId);
    logEvent(db, "mountain_rename", date, { detail: { mountain: mountainId, before: before.name, after: line } });
  })();
  return line;
}

/** 「このまとめは違う」の印を切り替える。切り替え後の状態を返す */
export function toggleFlag(db: DB, conversationId: number, date: string): boolean | undefined {
  const row = db.prepare(`SELECT flagged_wrong FROM conversations WHERE id = ?`).get(conversationId) as
    | { flagged_wrong: number }
    | undefined;
  if (!row) return undefined;
  const next = row.flagged_wrong === 1 ? 0 : 1;
  db.prepare(`UPDATE conversations SET flagged_wrong = ? WHERE id = ?`).run(next, conversationId);
  logEvent(db, "flag", date, { detail: { conversation: conversationId, flagged: next === 1 } });
  return next === 1;
}

/** ノードの枠の一覧（存在確認つき） */
export function kindOfNode(db: DB, nodeId: number) {
  const n = db.prepare(`SELECT kind FROM nodes WHERE id = ?`).get(nodeId) as { kind: string } | undefined;
  return n ? getKind(n.kind) : undefined;
}
