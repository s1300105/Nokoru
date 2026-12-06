import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { config } from "./config.js";

export type DB = Database.Database;

/**
 * データベースの形。変えるときは配列の末尾に足す（PRAGMA user_version で適用済みを管理）。
 * 会話の原文は保存しない。
 */
const MIGRATIONS: string[] = [
  `
  -- 取り込んだ会話1件ごとのまとめ
  CREATE TABLE conversations (
    id INTEGER PRIMARY KEY,
    created_on TEXT NOT NULL,          -- 取り込んだ日（YYYY-MM-DD、APP_TODAY に従う）
    created_at TEXT NOT NULL,          -- 取り込んだ時刻（ISO）
    source TEXT NOT NULL,              -- claude | chatgpt | gemini | other
    title TEXT NOT NULL,
    next_step TEXT NOT NULL DEFAULT '',
    entry TEXT NOT NULL,               -- どの入口から来たか（paste など）
    prompt_version TEXT NOT NULL,
    provider TEXT NOT NULL,
    model TEXT NOT NULL,
    truncated INTEGER NOT NULL DEFAULT 0,
    kept_ratio REAL NOT NULL DEFAULT 1,
    flagged_wrong INTEGER NOT NULL DEFAULT 0  -- 「このまとめは違う」
  );
  CREATE INDEX conversations_on ON conversations(created_on);

  -- 質問（復習カードのもと）
  CREATE TABLE questions (
    id INTEGER PRIMARY KEY,
    conversation_id INTEGER NOT NULL REFERENCES conversations(id),
    question TEXT NOT NULL,
    answer TEXT NOT NULL,
    resolved INTEGER NOT NULL,
    created_on TEXT NOT NULL
  );

  -- 概念（名前は正規化済み。name_key で同一判定）
  CREATE TABLE concepts (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    name_key TEXT NOT NULL UNIQUE
  );

  CREATE TABLE question_concepts (
    question_id INTEGER NOT NULL REFERENCES questions(id),
    concept_id INTEGER NOT NULL REFERENCES concepts(id),
    PRIMARY KEY (question_id, concept_id)
  );

  -- 未確認の主張
  CREATE TABLE claims (
    id INTEGER PRIMARY KEY,
    conversation_id INTEGER NOT NULL REFERENCES conversations(id),
    claim TEXT NOT NULL,
    created_on TEXT NOT NULL
  );

  CREATE TABLE claim_concepts (
    claim_id INTEGER NOT NULL REFERENCES claims(id),
    concept_id INTEGER NOT NULL REFERENCES concepts(id),
    PRIMARY KEY (claim_id, concept_id)
  );

  -- 会話のまとめに並ぶ質問（新しく保存したもの / 前にも聞いたもの）
  CREATE TABLE conversation_items (
    conversation_id INTEGER NOT NULL REFERENCES conversations(id),
    position INTEGER NOT NULL,
    question_id INTEGER NOT NULL REFERENCES questions(id),
    kind TEXT NOT NULL CHECK (kind IN ('new', 'repeat')),
    PRIMARY KEY (conversation_id, position)
  );

  -- 想起の記録（覚えていた / 忘れていた / 聞き直し）
  CREATE TABLE review_events (
    id INTEGER PRIMARY KEY,
    question_id INTEGER NOT NULL REFERENCES questions(id),
    kind TEXT NOT NULL CHECK (kind IN ('remembered', 'forgot', 'reasked')),
    on_date TEXT NOT NULL,
    created_at TEXT NOT NULL,
    conversation_id INTEGER REFERENCES conversations(id)
  );
  CREATE INDEX review_events_q ON review_events(question_id, on_date);

  -- AI の呼び出しごとの記録（原価の検証用）
  CREATE TABLE llm_calls (
    id INTEGER PRIMARY KEY,
    conversation_id INTEGER REFERENCES conversations(id),
    created_at TEXT NOT NULL,
    provider TEXT NOT NULL,
    model TEXT NOT NULL,
    prompt_version TEXT NOT NULL,
    attempt INTEGER NOT NULL,
    input_tokens INTEGER NOT NULL,
    output_tokens INTEGER NOT NULL,
    ok INTEGER NOT NULL,
    error TEXT
  );
  `,
];

export function openDb(file: string = config.dbPath): DB {
  if (file !== ":memory:") mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  migrate(db);
  return db;
}

function migrate(db: DB): void {
  const current = db.pragma("user_version", { simple: true }) as number;
  for (let v = current; v < MIGRATIONS.length; v++) {
    db.transaction(() => {
      db.exec(MIGRATIONS[v]);
      db.pragma(`user_version = ${v + 1}`);
    })();
  }
}

let shared: DB | undefined;

/** アプリ全体で使う DB（初回に開く） */
export function getDb(): DB {
  shared ??= openDb();
  return shared;
}
