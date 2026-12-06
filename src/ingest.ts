import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { config, today } from "./config.js";
import { getDb, type DB } from "./db.js";
import {
  SummaryError,
  summarize,
  MAX_CONTEXT_CONCEPTS,
  MAX_CONTEXT_QUESTIONS,
  type CallRecord,
  type SummarizeResult,
} from "./engine/summarize.js";
import type { LlmProvider } from "./llm/index.js";
import { conceptKey, normalizeConcept, normalizeText } from "./normalize.js";

/**
 * すべての入口が呼ぶ、会話の受け取り口。
 * 入口（貼り付け、将来のコネクタなど）を増やしても、ここと要約エンジンは変えない。
 */
export interface IngestInput {
  /** 会話のテキスト */
  text: string;
  /** どの AI の会話か（入口が知っていれば渡す。なければ要約エンジンが推定） */
  source?: string;
  /** 会話の題（入口が知っていれば渡す。なければ要約エンジンが付ける） */
  title?: string;
  /** どの入口から来たか（記録用） */
  entry?: string;
}

export type IngestResult =
  | {
      status: "saved";
      conversationId: number;
      date: string;
      newQuestions: number;
      repeats: number;
      truncated: boolean;
    }
  /** 同じ日にすでにまとめた質問しかなかった（何も増やしていない） */
  | { status: "duplicate"; date: string };

export interface IngestDeps {
  db?: DB;
  provider?: LlmProvider;
  /** 今日の日付（テスト用。ふだんは APP_TODAY か実際の日付） */
  today?: string;
}

const SOURCES = new Set(["claude", "chatgpt", "gemini", "other"]);

export async function ingest(input: IngestInput, deps: IngestDeps = {}): Promise<IngestResult> {
  const db = deps.db ?? getDb();
  const date = deps.today ?? today();
  const text = input.text.replace(/\r\n?/g, "\n").trim();
  if (!text) throw new SummaryError("貼り付けた内容が空です。会話のテキストを貼り付けてください。");

  const context = loadContext(db);
  let result: SummarizeResult;
  try {
    result = await summarize(
      {
        text,
        concepts: context.concepts,
        pastQuestions: context.pastQuestions.map((q) => ({ id: `q${q.id}`, question: q.question })),
      },
      deps.provider,
    );
  } catch (err) {
    // まとめは保存しないが、呼び出しの記録（トークン数）は残す
    if (err instanceof SummaryError) recordCalls(db, err.calls, null);
    throw err;
  }

  const saved = db.transaction(() => save(db, date, input, result, context))();
  if (saved.status === "saved" && config.keepRaw) keepRawText(date, saved.conversationId, text);
  return saved;
}

interface PastQuestion {
  id: number;
  question: string;
  created_on: string;
}

interface Context {
  concepts: string[];
  pastQuestions: PastQuestion[];
}

function loadContext(db: DB): Context {
  const concepts = db
    .prepare(
      `SELECT c.name,
              (SELECT count(*) FROM question_concepts qc WHERE qc.concept_id = c.id) +
              (SELECT count(*) FROM claim_concepts cc WHERE cc.concept_id = c.id) AS uses
         FROM concepts c
        ORDER BY uses DESC, c.id DESC
        LIMIT ?`,
    )
    .all(MAX_CONTEXT_CONCEPTS) as { name: string }[];
  const pastQuestions = db
    .prepare(`SELECT id, question, created_on FROM questions ORDER BY id DESC LIMIT ?`)
    .all(MAX_CONTEXT_QUESTIONS) as PastQuestion[];
  return { concepts: concepts.map((c) => c.name), pastQuestions };
}

type Planned = { kind: "new"; index: number } | { kind: "repeat"; questionId: number };

function save(
  db: DB,
  date: string,
  input: IngestInput,
  result: SummarizeResult,
  context: Context,
): IngestResult {
  const { output, meta } = result;
  const byId = new Map(context.pastQuestions.map((q) => [q.id, q]));
  const reaskedToday = new Set(
    (
      db
        .prepare(`SELECT question_id FROM review_events WHERE kind = 'reasked' AND on_date = ?`)
        .all(date) as { question_id: number }[]
    ).map((r) => r.question_id),
  );

  // 聞き直しの扱いを決める
  const planned: Planned[] = [];
  output.items.forEach((item, index) => {
    const ref = item.repeat_of
      ? byId.get(Number(item.repeat_of.slice(1)))
      : // 念のため：文面が完全に同じ過去の質問があれば、聞き直しとみなす
        context.pastQuestions.find((q) => normalizeText(q.question) === normalizeText(item.question));
    if (!ref) {
      planned.push({ kind: "new", index });
      return;
    }
    // 元の質問が今日のものなら、同じ会話の続きとみなして何もしない
    if (ref.created_on === date) return;
    // 今日すでに聞き直しを記録した質問も、重ねて記録しない
    if (reaskedToday.has(ref.id) || planned.some((p) => p.kind === "repeat" && p.questionId === ref.id)) return;
    planned.push({ kind: "repeat", questionId: ref.id });
  });

  // 質問はあったが、どれも今日すでにまとめたものだった → 何も増やさない
  if (output.items.length > 0 && planned.length === 0) {
    recordCalls(db, meta.calls, null);
    return { status: "duplicate", date };
  }

  const source = (input.source ?? output.source).trim().toLowerCase();
  const now = new Date().toISOString();
  const conversationId = Number(
    db
      .prepare(
        `INSERT INTO conversations
           (created_on, created_at, source, title, next_step, entry, prompt_version, provider, model, truncated, kept_ratio)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        date,
        now,
        SOURCES.has(source) ? source : "other",
        input.title?.trim() || output.conversation_title.trim(),
        output.next_step.trim(),
        input.entry ?? "paste",
        meta.promptVersion,
        meta.provider,
        meta.model,
        meta.truncated ? 1 : 0,
        meta.keptRatio,
      ).lastInsertRowid,
  );

  const insertQuestion = db.prepare(
    `INSERT INTO questions (conversation_id, question, answer, resolved, created_on) VALUES (?, ?, ?, ?, ?)`,
  );
  const insertItem = db.prepare(
    `INSERT INTO conversation_items (conversation_id, position, question_id, kind) VALUES (?, ?, ?, ?)`,
  );
  const insertEvent = db.prepare(
    `INSERT INTO review_events (question_id, kind, on_date, created_at, conversation_id) VALUES (?, ?, ?, ?, ?)`,
  );
  const linkQuestion = db.prepare(`INSERT OR IGNORE INTO question_concepts (question_id, concept_id) VALUES (?, ?)`);

  let newQuestions = 0;
  let repeats = 0;
  planned.forEach((p, position) => {
    if (p.kind === "new") {
      const item = output.items[p.index];
      const qid = Number(
        insertQuestion.run(conversationId, item.question.trim(), item.answer.trim(), item.resolved ? 1 : 0, date)
          .lastInsertRowid,
      );
      for (const cid of upsertConcepts(db, item.concepts)) linkQuestion.run(qid, cid);
      insertItem.run(conversationId, position, qid, "new");
      newQuestions++;
    } else {
      insertItem.run(conversationId, position, p.questionId, "repeat");
      insertEvent.run(p.questionId, "reasked", date, now, conversationId);
      repeats++;
    }
  });

  // 未確認の主張（すでに保存した主張と同じ文面なら重ねない）
  const savedClaims = new Set(
    (db.prepare(`SELECT claim FROM claims`).all() as { claim: string }[]).map((c) => normalizeText(c.claim)),
  );
  const insertClaim = db.prepare(`INSERT INTO claims (conversation_id, claim, created_on) VALUES (?, ?, ?)`);
  const linkClaim = db.prepare(`INSERT OR IGNORE INTO claim_concepts (claim_id, concept_id) VALUES (?, ?)`);
  for (const c of output.unverified_claims) {
    if (savedClaims.has(normalizeText(c.claim))) continue;
    savedClaims.add(normalizeText(c.claim));
    const claimId = Number(insertClaim.run(conversationId, c.claim.trim(), date).lastInsertRowid);
    for (const cid of upsertConcepts(db, c.concepts)) linkClaim.run(claimId, cid);
  }

  recordCalls(db, meta.calls, conversationId);
  return { status: "saved", conversationId, date, newQuestions, repeats, truncated: meta.truncated };
}

/** 概念名を正規化して保存し、ID を返す（同じ名前は1つにまとめる） */
function upsertConcepts(db: DB, names: string[]): number[] {
  const ids = new Set<number>();
  for (const raw of names) {
    const name = normalizeConcept(raw);
    if (!name) continue;
    const key = conceptKey(name);
    const found = db.prepare(`SELECT id FROM concepts WHERE name_key = ?`).get(key) as { id: number } | undefined;
    const id = found
      ? found.id
      : Number(db.prepare(`INSERT INTO concepts (name, name_key) VALUES (?, ?)`).run(name, key).lastInsertRowid);
    ids.add(id);
  }
  return [...ids];
}

function recordCalls(db: DB, calls: CallRecord[], conversationId: number | null): void {
  const stmt = db.prepare(
    `INSERT INTO llm_calls
       (conversation_id, created_at, provider, model, prompt_version, attempt, input_tokens, output_tokens, ok, error)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const now = new Date().toISOString();
  for (const c of calls) {
    stmt.run(conversationId, now, c.provider, c.model, c.promptVersion, c.attempt, c.inputTokens, c.outputTokens, c.ok ? 1 : 0, c.error);
  }
}

/** KEEP_RAW=1 のとき、原文を評価用に evals/inbox/ へ残す（git の対象外） */
function keepRawText(date: string, conversationId: number, text: string): void {
  mkdirSync(config.inboxDir, { recursive: true });
  writeFileSync(path.join(config.inboxDir, `${date}-c${conversationId}.txt`), text + "\n", "utf8");
}
