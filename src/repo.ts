import type { DB } from "./db.js";

/** 画面のためのデータの読み書き */

export interface DayItem {
  questionId: number;
  kind: "new" | "repeat";
  question: string;
  answer: string;
  resolved: boolean;
  /** 質問を最初に保存した日 */
  firstOn: string;
  concepts: string[];
}

export interface DayClaim {
  claim: string;
  concepts: string[];
}

export interface DayConversation {
  id: number;
  title: string;
  source: string;
  nextStep: string;
  truncated: boolean;
  keptRatio: number;
  flaggedWrong: boolean;
  model: string;
  promptVersion: string;
  /** 取り込んだ時刻（ISO） */
  createdAt: string;
  items: DayItem[];
  claims: DayClaim[];
}

export function getDay(db: DB, date: string): DayConversation[] {
  const convs = db
    .prepare(
      `SELECT id, title, source, next_step, truncated, kept_ratio, flagged_wrong, model, prompt_version, created_at
         FROM conversations WHERE created_on = ? ORDER BY id`,
    )
    .all(date) as any[];

  const itemsStmt = db.prepare(
    `SELECT ci.kind, q.id, q.question, q.answer, q.resolved, q.created_on,
            (SELECT group_concat(c.name, char(31)) FROM question_concepts qc JOIN concepts c ON c.id = qc.concept_id
              WHERE qc.question_id = q.id) AS concepts
       FROM conversation_items ci JOIN questions q ON q.id = ci.question_id
      WHERE ci.conversation_id = ? ORDER BY ci.position`,
  );
  const claimsStmt = db.prepare(
    `SELECT cl.claim,
            (SELECT group_concat(c.name, char(31)) FROM claim_concepts cc JOIN concepts c ON c.id = cc.concept_id
              WHERE cc.claim_id = cl.id) AS concepts
       FROM claims cl WHERE cl.conversation_id = ? ORDER BY cl.id`,
  );

  return convs.map((c) => ({
    id: c.id,
    title: c.title,
    source: c.source,
    nextStep: c.next_step,
    truncated: c.truncated === 1,
    keptRatio: c.kept_ratio,
    flaggedWrong: c.flagged_wrong === 1,
    model: c.model,
    promptVersion: c.prompt_version,
    createdAt: c.created_at,
    items: (itemsStmt.all(c.id) as any[]).map((r) => ({
      questionId: r.id,
      kind: r.kind,
      question: r.question,
      answer: r.answer,
      resolved: r.resolved === 1,
      firstOn: r.created_on,
      concepts: splitList(r.concepts),
    })),
    claims: (claimsStmt.all(c.id) as any[]).map((r) => ({ claim: r.claim, concepts: splitList(r.concepts) })),
  }));
}

function splitList(s: string | null): string[] {
  return s ? s.split("\u001f") : [];
}

export function questionExists(db: DB, questionId: number): boolean {
  return db.prepare(`SELECT 1 FROM questions WHERE id = ?`).get(questionId) !== undefined;
}

/** 自己採点を記録する（覚えていた / 忘れていた） */
export function addReview(db: DB, questionId: number, result: "remembered" | "forgot", date: string): void {
  db.prepare(
    `INSERT INTO review_events (question_id, kind, on_date, created_at) VALUES (?, ?, ?, ?)`,
  ).run(questionId, result, date, new Date().toISOString());
}

/** 「このまとめは違う」の印を切り替える。切り替え後の状態を返す */
export function toggleFlag(db: DB, conversationId: number): boolean | undefined {
  const row = db.prepare(`SELECT flagged_wrong FROM conversations WHERE id = ?`).get(conversationId) as
    | { flagged_wrong: number }
    | undefined;
  if (!row) return undefined;
  const next = row.flagged_wrong === 1 ? 0 : 1;
  db.prepare(`UPDATE conversations SET flagged_wrong = ? WHERE id = ?`).run(next, conversationId);
  return next === 1;
}
