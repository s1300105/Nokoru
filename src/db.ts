import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { config } from "./config.js";

export type DB = Database.Database;

/**
 * データベースの形。変えるときは配列の末尾に足す（PRAGMA user_version で適用済みを管理）。
 * 会話の原文は保存しない。残すのは部品と出所。
 */
const MIGRATIONS: string[] = [
  `
  -- 山：ノードのまとまり。AI がまとめ、本人が名前を付ける
  CREATE TABLE mountains (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    named_by_user INTEGER NOT NULL DEFAULT 0,  -- 0 のあいだは AI の仮の名前
    x REAL NOT NULL,                           -- 地図の上の中心（位置は保つ）
    y REAL NOT NULL,
    created_at TEXT NOT NULL
  );

  -- ノード：部品を入れる器。型ごとに枠が決まっている（型の定義は kinds/*.yaml）
  CREATE TABLE nodes (
    id INTEGER PRIMARY KEY,
    kind TEXT NOT NULL,
    title TEXT NOT NULL,
    mountain_id INTEGER NOT NULL REFERENCES mountains(id),
    starred INTEGER NOT NULL DEFAULT 0,
    own_summary TEXT NOT NULL DEFAULT '',      -- 本人が自分の言葉で書いた1行
    x REAL NOT NULL,
    y REAL NOT NULL,
    created_on TEXT NOT NULL,
    touched_on TEXT NOT NULL,                  -- 最後に触れた日（取り込み・聞き直し・整理）
    created_at TEXT NOT NULL
  );

  -- 取り込んだ会話1件ごとの記録（原文は持たない）
  CREATE TABLE conversations (
    id INTEGER PRIMARY KEY,
    source TEXT NOT NULL,                      -- claude | chatgpt | gemini | other
    title TEXT NOT NULL,
    real_question TEXT NOT NULL DEFAULT '',    -- 本当の問い
    shift TEXT NOT NULL DEFAULT '',            -- 考えが変わった点
    entry TEXT NOT NULL,                       -- どの入口から来たか（paste など）
    truncated INTEGER NOT NULL DEFAULT 0,
    kept_ratio REAL NOT NULL DEFAULT 1,
    flagged_wrong INTEGER NOT NULL DEFAULT 0,  -- 「このまとめは違う」
    prompt_version TEXT NOT NULL,
    provider TEXT NOT NULL,
    model TEXT NOT NULL,
    created_on TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX conversations_on ON conversations(created_on);

  -- 会話が触れたノード
  CREATE TABLE conversation_nodes (
    conversation_id INTEGER NOT NULL REFERENCES conversations(id),
    node_id INTEGER NOT NULL REFERENCES nodes(id),
    is_new INTEGER NOT NULL DEFAULT 0,
    became_target INTEGER NOT NULL DEFAULT 0,  -- この会話で「自分で組む対象」になった
    PRIMARY KEY (conversation_id, node_id)
  );

  -- 部品：会話から切り出した主張。出所と「未確認」の印を持つ最小単位
  --   今の置き場所が node_id/slot（どちらも NULL なら未整理）
  --   AI の組み方が ai_node_id/ai_slot（本人が書き足した部品は NULL）
  CREATE TABLE parts (
    id INTEGER PRIMARY KEY,
    text TEXT NOT NULL,
    unverified INTEGER NOT NULL DEFAULT 0,
    source TEXT NOT NULL,                      -- どの AI か（本人が書き足したものは self）
    conversation_id INTEGER REFERENCES conversations(id),
    node_id INTEGER REFERENCES nodes(id),
    slot TEXT,
    ai_node_id INTEGER REFERENCES nodes(id),
    ai_slot TEXT,
    placed_by TEXT CHECK (placed_by IN ('ai', 'user')),
    superseded_by INTEGER REFERENCES parts(id), -- 後の部品で内容が変わった
    created_on TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX parts_node ON parts(node_id, slot);
  CREATE INDEX parts_ai_node ON parts(ai_node_id);
  CREATE INDEX parts_conv ON parts(conversation_id);

  -- 聞き直し（いつ、どのノードのどの枠で起きたか）
  CREATE TABLE reasks (
    id INTEGER PRIMARY KEY,
    node_id INTEGER NOT NULL REFERENCES nodes(id),
    slot TEXT NOT NULL,
    question TEXT NOT NULL,
    conversation_id INTEGER NOT NULL REFERENCES conversations(id),
    on_date TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX reasks_node ON reasks(node_id);

  -- 空いた枠に用意した「次に聞く質問」（ノードと枠ごとに最新の1つ）
  CREATE TABLE next_questions (
    node_id INTEGER NOT NULL REFERENCES nodes(id),
    slot TEXT NOT NULL,
    question TEXT NOT NULL,
    conversation_id INTEGER REFERENCES conversations(id),
    created_at TEXT NOT NULL,
    PRIMARY KEY (node_id, slot)
  );

  -- 線：ノード同士の関係。AI が候補を出し、本人が確かめる
  --   a → b の向きで読む（前提：a は b の前提 / 具体例：a は b の具体例）
  CREATE TABLE edges (
    id INTEGER PRIMARY KEY,
    a_id INTEGER NOT NULL REFERENCES nodes(id),
    b_id INTEGER NOT NULL REFERENCES nodes(id),
    type TEXT NOT NULL CHECK (type IN ('前提', '対比', '同じ考え方', '具体例')),
    status TEXT NOT NULL CHECK (status IN ('proposed', 'confirmed', 'rejected')),
    ai_type TEXT,                              -- AI が出した種類（本人が作った線は NULL）
    created_by TEXT NOT NULL CHECK (created_by IN ('ai', 'user')),
    conversation_id INTEGER REFERENCES conversations(id),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX edges_a ON edges(a_id);
  CREATE INDEX edges_b ON edges(b_id);

  -- 最初から記録するもの：整理操作、線の確認と付け替え、ノードを開いた履歴、前提文を使った履歴
  CREATE TABLE events (
    id INTEGER PRIMARY KEY,
    kind TEXT NOT NULL,
    node_id INTEGER,
    part_id INTEGER,
    edge_id INTEGER,
    detail TEXT NOT NULL DEFAULT '{}',         -- JSON
    on_date TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX events_kind ON events(kind, on_date);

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

/** アプリ全体で使う接続（最初の呼び出しで開く） */
export function getDb(): DB {
  shared ??= openDb();
  return shared;
}
