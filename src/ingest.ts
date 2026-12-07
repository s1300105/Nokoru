import { today as todayFn } from "./config.js";
import type { DB } from "./db.js";
import { getDb } from "./db.js";
import { EngineError, runEngine, type CallRecord } from "./engine/integrate.js";
import type { PromptMountain, PromptNode } from "./engine/prompt.js";
import type { EngineOutput } from "./engine/schema.js";
import { getKind } from "./kinds.js";
import type { LlmProvider } from "./llm/index.js";
import { mountainCenter, nodePosition } from "./positions.js";
import { normalizeText } from "./text.js";

/** 要約エンジンに中身ごと見せる部品の字数の目安（超えたノードは題だけ見せる） */
export const CONTEXT_CHAR_BUDGET = 16_000;
/** 要約エンジンに見せるノードの数の上限 */
export const CONTEXT_MAX_NODES = 400;

export type IngestResult =
  | { status: "saved"; conversationId: number; date: string }
  | { status: "duplicate"; date: string };

export interface IngestOptions {
  db?: DB;
  provider?: LlmProvider;
  today?: string;
}

/**
 * 会話を取り込む。原文は要約エンジンに渡したら捨てる（どこにも保存しない）。
 * エンジンの案のうち、「自分で組む対象」（星か聞き直しのあるノード）に入る部品は未整理に置き、
 * それ以外は AI の組み方のまま枠に入れる。
 */
export async function ingest(input: { text: string; entry?: string }, opts: IngestOptions = {}): Promise<IngestResult> {
  const db = opts.db ?? getDb();
  const date = opts.today ?? todayFn();
  const text = input.text.trim();
  if (!text) throw new EngineError("会話のテキストが空です。AIとの会話を貼り付けてください。");

  const context = buildContext(db);
  let result;
  try {
    result = await runEngine({ text, ...context }, opts.provider);
  } catch (err) {
    if (err instanceof EngineError) saveCalls(db, null, err.calls);
    throw err;
  }
  return apply(db, result.output, result.meta, { date, entry: input.entry ?? "paste" });
}

/** 要約エンジンに見せる既存の山とノード（最近触れたものから、中身は字数の目安まで） */
export function buildContext(db: DB): { nodes: PromptNode[]; mountains: PromptMountain[] } {
  const mountains = (db.prepare(`SELECT id, name FROM mountains ORDER BY id`).all() as { id: number; name: string }[]).map(
    (m) => ({ ref: `m${m.id}`, name: m.name }),
  );
  const rows = db
    .prepare(`SELECT id, kind, title, mountain_id FROM nodes ORDER BY touched_on DESC, id DESC LIMIT ?`)
    .all(CONTEXT_MAX_NODES) as { id: number; kind: string; title: string; mountain_id: number }[];
  const partsStmt = db.prepare(
    `SELECT id, text, COALESCE(slot, ai_slot) AS slot FROM parts
      WHERE superseded_by IS NULL AND (node_id = ? OR (node_id IS NULL AND ai_node_id = ?)) ORDER BY id`,
  );

  let used = 0;
  const nodes: PromptNode[] = rows.map((n) => {
    const base = { ref: `n${n.id}`, kind: n.kind, title: n.title, mountainRef: `m${n.mountain_id}` };
    if (used > CONTEXT_CHAR_BUDGET) return base;
    const parts = partsStmt.all(n.id, n.id) as { id: number; text: string; slot: string }[];
    used += parts.reduce((s, p) => s + p.text.length + 6, n.title.length);
    const kind = getKind(n.kind);
    const slots = (kind?.slots ?? []).map((s) => ({
      slot: s.id,
      parts: parts.filter((p) => p.slot === s.id).map((p) => ({ ref: `p${p.id}`, text: p.text })),
    }));
    return { ...base, slots };
  });
  return { nodes, mountains };
}

function apply(
  db: DB,
  out: EngineOutput,
  meta: { provider: string; model: string; promptVersion: string; truncated: boolean; keptRatio: number; calls: CallRecord[] },
  opts: { date: string; entry: string },
): IngestResult {
  const { date } = opts;
  const now = new Date().toISOString();
  const idOf = (ref: string) => Number(ref.slice(1));

  // 聞き直しは、前の日までに入っていた枠をまた聞いたときだけ数える。
  // その日に部品が入った枠や、その日にもう聞き直した枠は数えない（同じ会話を貼り直したときなど）
  const slotDays = db.prepare(
    `SELECT MIN(created_on) AS first, MAX(created_on) AS last FROM parts WHERE superseded_by IS NULL
       AND ((node_id = ? AND slot = ?) OR (node_id IS NULL AND ai_node_id = ? AND ai_slot = ?))`,
  );
  const reaskedOn = db.prepare(`SELECT 1 FROM reasks WHERE node_id = ? AND slot = ? AND on_date = ?`);
  const seen = new Set<string>();
  const reasks = out.reasks.filter((r) => {
    const id = idOf(r.node);
    const key = `${id}:${r.slot}`;
    if (seen.has(key)) return false;
    seen.add(key);
    if (reaskedOn.get(id, r.slot, date)) return false;
    const days = slotDays.get(id, r.slot, id, r.slot) as { first: string | null; last: string | null };
    return days.first !== null && days.last! < date;
  });

  // 新しく増えるものがなく、聞き直しも同じ日のものだけなら、同じ会話の貼り直しとみなして保存しない
  if (out.parts.length === 0 && out.new_nodes.length === 0 && out.reasks.length > 0 && reasks.length === 0) {
    saveCalls(db, null, meta.calls);
    return { status: "duplicate", date };
  }

  const conversationId = db.transaction(() => {
    const conv = db
      .prepare(
        `INSERT INTO conversations (source, title, real_question, shift, entry, truncated, kept_ratio, prompt_version, provider, model, created_on, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        out.source,
        out.conversation_title.trim(),
        out.real_question.trim(),
        out.shift.trim(),
        opts.entry,
        meta.truncated ? 1 : 0,
        meta.keptRatio,
        meta.promptVersion,
        meta.provider,
        meta.model,
        date,
        now,
      );
    const cid = Number(conv.lastInsertRowid);
    saveCalls(db, cid, meta.calls);

    // ── 山と新しいノード ──
    const nodeIds = new Map<string, number>();
    const touched = new Map<number, { isNew: boolean; becameTarget: boolean }>();
    const mountainByName = new Map<string, number>();
    for (const m of db.prepare(`SELECT id, name FROM mountains`).all() as { id: number; name: string }[]) {
      mountainByName.set(normalizeText(m.name).toLowerCase(), m.id);
    }
    for (const n of out.new_nodes) {
      let mountainId: number;
      if (/^m\d+$/.test(n.mountain)) mountainId = idOf(n.mountain);
      else {
        const key = normalizeText(n.mountain).toLowerCase();
        const found = mountainByName.get(key);
        if (found) mountainId = found;
        else {
          const count = (db.prepare(`SELECT COUNT(*) AS c FROM mountains`).get() as { c: number }).c;
          const c = mountainCenter(count);
          mountainId = Number(
            db
              .prepare(`INSERT INTO mountains (name, x, y, created_at) VALUES (?, ?, ?, ?)`)
              .run(normalizeText(n.mountain), c.x, c.y, now).lastInsertRowid,
          );
          mountainByName.set(key, mountainId);
        }
      }
      const center = db.prepare(`SELECT x, y FROM mountains WHERE id = ?`).get(mountainId) as { x: number; y: number };
      const k = (db.prepare(`SELECT COUNT(*) AS c FROM nodes WHERE mountain_id = ?`).get(mountainId) as { c: number }).c;
      const pos = nodePosition(center, k);
      const id = Number(
        db
          .prepare(
            `INSERT INTO nodes (kind, title, mountain_id, x, y, created_on, touched_on, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(n.kind, n.title.trim(), mountainId, pos.x, pos.y, date, date, now).lastInsertRowid,
      );
      nodeIds.set(n.ref, id);
      touched.set(id, { isNew: true, becameTarget: false });
    }
    const resolve = (ref: string) => nodeIds.get(ref) ?? idOf(ref);

    // ── 聞き直し。初めて聞き直したノードは「自分で組む対象」になり、AI が置いた部品を未整理に戻す ──
    const isTarget = db.prepare(
      `SELECT (starred = 1 OR EXISTS (SELECT 1 FROM reasks r WHERE r.node_id = nodes.id)) AS t FROM nodes WHERE id = ?`,
    );
    for (const r of reasks) {
      const nodeId = resolve(r.node);
      const wasTarget = (isTarget.get(nodeId) as { t: number }).t === 1;
      db.prepare(`INSERT INTO reasks (node_id, slot, question, conversation_id, on_date, created_at) VALUES (?, ?, ?, ?, ?, ?)`).run(
        nodeId,
        r.slot,
        r.question.trim(),
        cid,
        date,
        now,
      );
      if (!wasTarget) unplaceAiParts(db, nodeId);
      const t = touched.get(nodeId) ?? { isNew: false, becameTarget: false };
      touched.set(nodeId, { ...t, becameTarget: t.becameTarget || !wasTarget });
    }

    // ── 部品 ──
    const insertPart = db.prepare(
      `INSERT INTO parts (text, unverified, source, conversation_id, node_id, slot, ai_node_id, ai_slot, placed_by, created_on, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const p of out.parts) {
      const nodeId = resolve(p.node);
      const target = (isTarget.get(nodeId) as { t: number }).t === 1;
      const partId = Number(
        insertPart.run(
          p.text.trim(),
          p.unverified ? 1 : 0,
          out.source,
          cid,
          target ? null : nodeId,
          target ? null : p.slot,
          nodeId,
          p.slot,
          target ? null : "ai",
          date,
          now,
        ).lastInsertRowid,
      );
      if (p.replaces) db.prepare(`UPDATE parts SET superseded_by = ? WHERE id = ? AND superseded_by IS NULL`).run(partId, idOf(p.replaces));
      if (!touched.has(nodeId)) touched.set(nodeId, { isNew: false, becameTarget: false });
    }

    // ── 次に聞く質問（空いた枠だけ。埋まった枠の質問は消す） ──
    const slotHasParts = db.prepare(
      `SELECT 1 FROM parts WHERE superseded_by IS NULL AND ((node_id = ? AND slot = ?) OR (node_id IS NULL AND ai_node_id = ? AND ai_slot = ?)) LIMIT 1`,
    );
    for (const p of out.parts) {
      db.prepare(`DELETE FROM next_questions WHERE node_id = ? AND slot = ?`).run(resolve(p.node), p.slot);
    }
    for (const q of out.next_questions) {
      const nodeId = resolve(q.node);
      if (slotHasParts.get(nodeId, q.slot, nodeId, q.slot)) continue;
      db.prepare(
        `INSERT INTO next_questions (node_id, slot, question, conversation_id, created_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (node_id, slot) DO UPDATE SET question = excluded.question, conversation_id = excluded.conversation_id, created_at = excluded.created_at`,
      ).run(nodeId, q.slot, q.question.trim(), cid, now);
    }

    // ── 線の候補（同じ2つのノードの間に線があれば、確かめ済みでも断ったものでも出し直さない） ──
    for (const l of out.links) {
      const a = resolve(l.from);
      const b = resolve(l.to);
      const exists = db
        .prepare(`SELECT 1 FROM edges WHERE (a_id = ? AND b_id = ?) OR (a_id = ? AND b_id = ?)`)
        .get(a, b, b, a);
      if (exists) continue;
      db.prepare(
        `INSERT INTO edges (a_id, b_id, type, status, ai_type, created_by, conversation_id, created_at, updated_at)
         VALUES (?, ?, ?, 'proposed', ?, 'ai', ?, ?, ?)`,
      ).run(a, b, l.type, l.type, cid, now, now);
    }

    // ── 触れたノード ──
    for (const [nodeId, t] of touched) {
      db.prepare(
        `INSERT INTO conversation_nodes (conversation_id, node_id, is_new, became_target) VALUES (?, ?, ?, ?)`,
      ).run(cid, nodeId, t.isNew ? 1 : 0, t.becameTarget ? 1 : 0);
      db.prepare(`UPDATE nodes SET touched_on = ? WHERE id = ?`).run(date, nodeId);
    }
    return cid;
  })();

  return { status: "saved", conversationId, date };
}

/** AI が置いた部品を未整理に戻す（AI の組み方は ai_node_id / ai_slot に残る） */
export function unplaceAiParts(db: DB, nodeId: number): number {
  return db
    .prepare(`UPDATE parts SET node_id = NULL, slot = NULL, placed_by = NULL WHERE node_id = ? AND placed_by = 'ai'`)
    .run(nodeId).changes;
}

function saveCalls(db: DB, conversationId: number | null, calls: CallRecord[]): void {
  const stmt = db.prepare(
    `INSERT INTO llm_calls (conversation_id, created_at, provider, model, prompt_version, attempt, input_tokens, output_tokens, ok, error)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const now = new Date().toISOString();
  for (const c of calls) {
    stmt.run(conversationId, now, c.provider, c.model, c.promptVersion, c.attempt, c.inputTokens, c.outputTokens, c.ok ? 1 : 0, c.error);
  }
}
