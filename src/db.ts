import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import path from "node:path";

export type DB = Database.Database;

/**
 * データベースの形。変えるときは配列の末尾に足す（PRAGMA user_version で適用済みを管理）。
 *
 * 地図の点は2種類：
 *   ○ convs … AI との会話1つ（分けない）
 *   ● notes … 新規ページで自分で組んだノート
 * 地図の点は 'c12' / 'n5' のような文字列（ref）で指す。
 */
export const MIGRATIONS: string[] = [
  `
  CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);

  CREATE TABLE themes (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  -- ○ AI との会話
  CREATE TABLE convs (
    id INTEGER PRIMARY KEY,
    source TEXT NOT NULL,              -- chatgpt | claude | paste | wakeline
    ai TEXT NOT NULL,                  -- ChatGPT / Claude / AI / Wakeline
    ext_id TEXT,                       -- エクスポートの中の id（同じ会話を二重に入れないため）
    fingerprint TEXT NOT NULL,         -- 本文から作る目印（貼り付けの二重取り込みを防ぐ）
    title TEXT NOT NULL,
    summary TEXT NOT NULL DEFAULT '',
    theme_id INTEGER REFERENCES themes(id),
    day TEXT NOT NULL,                 -- 会話の日付
    imported_at TEXT NOT NULL,
    hidden INTEGER NOT NULL DEFAULT 0, -- 「いらない」で地図から外した（消してはいない）
    merged_into INTEGER,               -- 「まとめる」でほかの会話に入った
    parent TEXT,                       -- 親の ref
    folded INTEGER NOT NULL DEFAULT 0,
    x REAL NOT NULL DEFAULT 0,         -- テーマの円の中の位置（-1〜1）
    y REAL NOT NULL DEFAULT 0,
    emb BLOB,
    named_by TEXT NOT NULL DEFAULT '', -- 名前と要約を付けたモデル
    prompt_version TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX convs_theme ON convs(theme_id);
  CREATE UNIQUE INDEX convs_ext ON convs(source, ext_id) WHERE ext_id IS NOT NULL;

  -- 会話の発言。本文は暗号化して持つ（AI の返答も含め、圧縮してから暗号化）
  CREATE TABLE turns (
    id INTEGER PRIMARY KEY,
    conv_id INTEGER NOT NULL REFERENCES convs(id) ON DELETE CASCADE,
    idx INTEGER NOT NULL,
    role TEXT NOT NULL,                -- user | ai
    body BLOB NOT NULL,
    hide TEXT,                         -- 自動で隠した理由（aizuchi ctrl code paste regen dup）
    emb BLOB                           -- 自分の発言だけ（聞き直し・前に書いたことを探すため）
  );
  CREATE INDEX turns_conv ON turns(conv_id, idx);

  -- ● ノート
  CREATE TABLE notes (
    id INTEGER PRIMARY KEY,
    title TEXT NOT NULL DEFAULT '',
    template TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'draft',  -- draft | saved
    theme_id INTEGER REFERENCES themes(id),
    side_conv INTEGER,                     -- 横に開いている会話
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    day TEXT NOT NULL,                     -- ノートにした日（下書きは作った日）
    parent TEXT,
    folded INTEGER NOT NULL DEFAULT 0,
    x REAL NOT NULL DEFAULT 0,
    y REAL NOT NULL DEFAULT 0,
    emb BLOB
  );

  -- ノートの部品
  CREATE TABLE parts (
    id INTEGER PRIMARY KEY,
    note_id INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
    key TEXT NOT NULL,                 -- 画面の中での id
    kind TEXT NOT NULL,                -- goal reason basis q sum ng tl ts none / u12（自分で作った部品）
    label TEXT NOT NULL DEFAULT '',
    text TEXT NOT NULL DEFAULT '',
    x REAL NOT NULL, y REAL NOT NULL, w REAL NOT NULL,
    from_conv INTEGER,                 -- 会話から入れた部品
    emb BLOB
  );
  CREATE INDEX parts_note ON parts(note_id);

  CREATE TABLE part_links (
    note_id INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
    a TEXT NOT NULL,
    b TEXT NOT NULL
  );

  -- ● がどの ○ から作られたか（地図の点線）
  CREATE TABLE note_convs (
    note_id INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
    conv_id INTEGER NOT NULL,
    PRIMARY KEY (note_id, conv_id)
  );

  -- ● と ● のつながり（地図の線）
  CREATE TABLE note_rels (
    a INTEGER NOT NULL, b INTEGER NOT NULL,
    kind TEXT NOT NULL,                -- 解決の手がかり 似たまとめ 相反するまとめ 関連する問い
    score REAL NOT NULL,
    method TEXT NOT NULL, model TEXT NOT NULL, prompt_version TEXT NOT NULL,
    PRIMARY KEY (a, b)
  );

  -- ○ を押したときに出る手がかり（役に立ちそうな ●）
  CREATE TABLE clues (
    conv_id INTEGER NOT NULL,
    note_id INTEGER NOT NULL,
    kind TEXT NOT NULL,                -- 前提 似た例 似た考え 近い話題 出発点
    score REAL NOT NULL,
    method TEXT NOT NULL, model TEXT NOT NULL, prompt_version TEXT NOT NULL,
    PRIMARY KEY (conv_id, note_id)
  );

  CREATE TABLE custom_kinds (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    swatch TEXT NOT NULL
  );

  CREATE TABLE templates (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    body TEXT NOT NULL,                -- { items, links } の JSON
    created_at TEXT NOT NULL
  );

  -- 地図の直し（まとめる・いらない・親を選ぶ・取り込み）の記録。元に戻すのに使う
  CREATE TABLE ops (
    id INTEGER PRIMARY KEY,
    kind TEXT NOT NULL,
    target TEXT NOT NULL,
    before TEXT NOT NULL,
    at TEXT NOT NULL,
    undone INTEGER NOT NULL DEFAULT 0
  );

  -- 提案への反応（あとで小さなモデルを育てるため）
  CREATE TABLE reactions (
    id INTEGER PRIMARY KEY,
    stype TEXT NOT NULL,               -- 提案の種類
    target TEXT NOT NULL,              -- 対象
    method TEXT NOT NULL DEFAULT '',   -- どう見つけたか
    score REAL,
    model TEXT NOT NULL DEFAULT '',
    prompt_version TEXT NOT NULL DEFAULT '',
    reaction TEXT NOT NULL,
    user_text TEXT NOT NULL DEFAULT '',
    at TEXT NOT NULL
  );
  CREATE INDEX reactions_target ON reactions(stype, target);

  -- 効く説明
  CREATE TABLE explains (
    id INTEGER PRIMARY KEY,
    turn_ids TEXT NOT NULL,            -- 聞き直しのまとまりに入っていた発言（JSON）
    question TEXT NOT NULL,
    cause TEXT NOT NULL,
    said TEXT NOT NULL,                -- 根拠にした本人の発言（JSON）
    why TEXT NOT NULL,
    form TEXT NOT NULL,
    paras TEXT NOT NULL,               -- JSON
    start_kind TEXT NOT NULL,          -- note | answer | none
    start_label TEXT NOT NULL,
    conv_id INTEGER,                   -- 点線の ○（Wakeline との会話）
    made_day TEXT NOT NULL,
    wrong INTEGER NOT NULL DEFAULT 0,
    model TEXT NOT NULL,
    prompt_version TEXT NOT NULL
  );

  -- 分析の結果（押したときにだけ作る。元のデータが変わったら作り直す）
  CREATE TABLE cache (
    key TEXT PRIMARY KEY,
    stamp TEXT NOT NULL,
    value TEXT NOT NULL
  );

  -- 使われ方の記録とご意見（この PC の中だけに残す）
  CREATE TABLE events (id INTEGER PRIMARY KEY, name TEXT NOT NULL, data TEXT NOT NULL DEFAULT '', at TEXT NOT NULL);
  CREATE TABLE feedback (id INTEGER PRIMARY KEY, text TEXT NOT NULL, screen TEXT NOT NULL DEFAULT '', at TEXT NOT NULL);

  -- はじめての取り込み
  CREATE TABLE jobs (
    id INTEGER PRIMARY KEY,
    status TEXT NOT NULL,              -- staged | running | done | failed
    source TEXT NOT NULL,
    step INTEGER NOT NULL DEFAULT 0,
    done INTEGER NOT NULL DEFAULT 0,
    total INTEGER NOT NULL DEFAULT 0,
    staged TEXT NOT NULL,              -- 読み込んだ会話とテーマの候補（暗号化した JSON を base64 で）
    result TEXT NOT NULL DEFAULT '',
    error TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  `,
  `
  -- 地図で点を自分で動かしたら 1。x, y は見えている位置（円の中心からの相対）になり、並べ直さない
  ALTER TABLE convs ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE notes ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;
  `,
  `
  -- テーマを決めていない点は「その他」に入れる（はじめての取り込みの「分類できなかったもの」も「その他」にまとめる）
  INSERT INTO themes(name, created_at)
    SELECT 'その他', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE NOT EXISTS (SELECT 1 FROM themes WHERE name = 'その他')
      AND (EXISTS (SELECT 1 FROM convs WHERE theme_id IS NULL)
        OR EXISTS (SELECT 1 FROM notes WHERE theme_id IS NULL AND status = 'saved')
        OR EXISTS (SELECT 1 FROM themes WHERE name = '分類できなかったもの'));
  UPDATE convs SET theme_id = (SELECT id FROM themes WHERE name = 'その他')
    WHERE theme_id IS NULL OR theme_id IN (SELECT id FROM themes WHERE name = '分類できなかったもの');
  UPDATE notes SET theme_id = (SELECT id FROM themes WHERE name = 'その他')
    WHERE (theme_id IS NULL AND status = 'saved') OR theme_id IN (SELECT id FROM themes WHERE name = '分類できなかったもの');
  DELETE FROM themes WHERE name = '分類できなかったもの';
  `,
  `
  -- 「その他」は空でも地図に出すので、はじめから作っておく
  INSERT INTO themes(name, created_at)
    SELECT 'その他', strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE NOT EXISTS (SELECT 1 FROM themes WHERE name = 'その他');
  `,
  `
  -- 地図でテーマの円を自分で動かしたら、その中心（地図の座標）。NULL なら自動で並べる
  ALTER TABLE themes ADD COLUMN cx REAL;
  ALTER TABLE themes ADD COLUMN cy REAL;
  `,
  `
  -- 自分で作った部品の形（rect は今までどおりの長方形）
  ALTER TABLE custom_kinds ADD COLUMN shape TEXT NOT NULL DEFAULT 'rect';
  `,
  `
  -- 部品の高さ（0 は中身に合わせる）。囲み（kind が frame・oval）は高さを持つ
  ALTER TABLE parts ADD COLUMN h REAL NOT NULL DEFAULT 0;
  -- 線の向き（'' なし、'>' a→b、'<' b→a、'<>' 両向き）・点線・線の上の言葉
  ALTER TABLE part_links ADD COLUMN dir TEXT NOT NULL DEFAULT '';
  ALTER TABLE part_links ADD COLUMN dash INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE part_links ADD COLUMN label TEXT NOT NULL DEFAULT '';
  `,
  `
  -- 名前を Nokoru から Wakeline に変えた。アプリが作った説明の会話の印も変える
  UPDATE convs SET source = 'wakeline', ai = 'Wakeline' WHERE source = 'nokoru';
  `,
  `
  -- 問いの設計図の部品：使える・一部だけ・まだ（？）と、外の AI に聞く質問・元にした部品（JSON）
  ALTER TABLE parts ADD COLUMN bp TEXT NOT NULL DEFAULT '';
  `,
  `
  -- 問いの設計図の ？ から作ったノート：どの設計図のどの部品から来たか（"設計図の id:部品の key"）
  ALTER TABLE notes ADD COLUMN bp_from TEXT NOT NULL DEFAULT '';
  `,
  `
  -- テスト：テーマごとに、本当に理解しているかを確かめる。1 回に問いを 3 つまで
  CREATE TABLE quizzes (
    id INTEGER PRIMARY KEY,
    theme_id INTEGER NOT NULL,
    day TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE quiz_items (
    id INTEGER PRIMARY KEY,
    quiz_id INTEGER NOT NULL REFERENCES quizzes(id) ON DELETE CASCADE,
    idx INTEGER NOT NULL,
    question TEXT NOT NULL,
    convs TEXT NOT NULL,               -- 出題の元にした聞いたこと（JSON の id の並び）
    answer TEXT,                       -- 本人の答え（答えるまでは NULL、分からないは空）
    verdict TEXT NOT NULL DEFAULT '',  -- ok part no
    result TEXT NOT NULL DEFAULT '',   -- 言えていること・足りないこと・違うこと・前のノート（JSON）
    note_id INTEGER                    -- 「ノートにする」で作ったノート
  );
  `,
  `
  -- グループ：チームのために書くノート（"item:共有の番号" か "gap:共有の番号:部品の key"）。保存するとチームに出す
  ALTER TABLE notes ADD COLUMN team_for TEXT NOT NULL DEFAULT '';
  `,
  `
  -- グループ：チームのノートでのテスト。結果は本人だけのもの（グループのデータには入れない）
  CREATE TABLE team_quizzes (
    id INTEGER PRIMARY KEY,
    title TEXT NOT NULL,               -- 何のテストか（「はじめての人へ」や、ノートの題）
    day TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE team_quiz_items (
    id INTEGER PRIMARY KEY,
    quiz_id INTEGER NOT NULL REFERENCES team_quizzes(id) ON DELETE CASCADE,
    idx INTEGER NOT NULL,
    question TEXT NOT NULL,
    items TEXT NOT NULL,               -- 元にしたチームのノート（共有の番号の JSON の並び）
    answer TEXT,
    verdict TEXT NOT NULL DEFAULT '',
    result TEXT NOT NULL DEFAULT ''
  );
  `,
  `
  -- グループのテストは、プロジェクトごと（古いものはプロジェクト 1）
  ALTER TABLE team_quizzes ADD COLUMN project INTEGER NOT NULL DEFAULT 1;
  `,
];

export function openDb(file: string): DB {
  if (file !== ":memory:") mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  const version = db.pragma("user_version", { simple: true }) as number;
  for (let v = version; v < MIGRATIONS.length; v++) {
    db.transaction(() => {
      db.exec(MIGRATIONS[v]!);
      db.pragma(`user_version = ${v + 1}`);
    })();
  }
  return db;
}

export function kvGet(db: DB, key: string): string | undefined {
  return (db.prepare("SELECT value FROM kv WHERE key = ?").get(key) as { value: string } | undefined)?.value;
}

export function kvSet(db: DB, key: string, value: string): void {
  db.prepare("INSERT INTO kv(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
}
