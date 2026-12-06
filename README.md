# Nokoru（試作）

AI に聞いたことが残る道具です。AI との会話を貼り付けると、このシステムの中の AI（要約エンジン）がまとめます。
まとめの見出しは自分の質問で、答えは伏せてあり、タップで確かめます。
利用者は1人、手元の PC だけで動かす前提です（公開も認証もしていません）。

- 今の段階：マイルストーン1（取り込みとまとめ画面、要約エンジン、評価の土台）
- 画面：`/ingest`（取り込む）、`/day/YYYY-MM-DD`（その日のまとめ）

## 必要なもの

- Node.js 22 以上（`node -v` で確認）
- Anthropic の API キー（mock モードだけなら不要）

## セットアップ

```bash
npm install
cp .env.example .env      # Windows のコマンドプロンプトなら: copy .env.example .env
```

### API キーの設定

要約エンジンは Anthropic の Claude API を呼びます（既定のモデルは `claude-haiku-5-5`）。
Console のアカウントは claude.ai のアカウントとは別で、支払いも別です。

1. https://platform.claude.com にサインインする（なければ作る）。
2. Billing でクレジットを買う。Max、Ultra、Team のプランには、月ごとの API クレジットが付いていることがあります。
3. https://platform.claude.com/settings/keys で「Create Key」を押し、表示されたキーをコピーする。
4. `.env` の `ANTHROPIC_API_KEY=` の後ろに貼る。

`.env` は `.gitignore` に入っているので、コミットされません。

キーを作らずに、Anthropic の CLI でブラウザからサインインする方法（`ant auth login`）もあります。
SDK はそのサインインを自動で使います。その場合は `.env` の `ANTHROPIC_API_KEY` を空のままにしてください。
ただし Claude Code を使っていて、そのログインが切れそうだと警告されたら、先に Claude Code で `/login` をしてください。
そうしないと、Claude Code がこのサインインに切り替わり、Console 側の課金になることがあります。

### 料金の目安

Claude Haiku 5.5 は、入力が10万トークン以下なら入力 $0.10、出力 $0.50（100万トークンあたり）です。10万トークンを超えると、それぞれ $0.50 と $2.50 に上がります。
Nokoru は1回の呼び出しの入力を8万トークン以下に抑えます。超える場合は、会話の古い側を省きます（省いたことは画面に出ます）。
実際に使ったトークン数は、呼び出しごとに `llm_calls` テーブルへ記録します。

## 起動

```bash
npm start
```

ブラウザで http://localhost:3000 を開きます（ポートは `.env` の `PORT` で変えられます）。

- API を呼ばずに試すとき：`.env` を `LLM_MODE=mock` にする。
  `evals/cases/` の見本と同じ文面を貼ると、その見本の固定の結果が返ります。
  それ以外の文面には、決まった形の結果が返ります。
- データは `data/nokoru.db`（SQLite）に保存します。消せば最初からやり直せます。
- 既定では、この PC からしか開けません。スマホで同じ Wi-Fi から開くには `HOST=0.0.0.0` にします。
  ただし認証がないので、同じネットワークの人なら誰でも開けます。信頼できるネットワークでだけ使ってください。

## 使い方

1. AI との会話の画面で、会話を選んでコピーします（全選択で、サイドバーなどが混じってもかまいません）。
2. 「取り込む」に貼り付けて「まとめる」を押します。終わると、その日のまとめに移ります。
3. まとめでは、質問を見て頭の中で思い出してから「答えを見る」を押し、「覚えていた」「忘れていた」を押します。
4. まとめが違うと思ったら「このまとめは違う」を押します（もう一度押すと印が外れます）。

前に聞いたことと同じ質問は、新しい質問として増えません。
別の日にまた聞いた場合は、元の質問に「聞き直し」が1回記録され、「前にも聞いた（初回の日付）」と出ます。答えは元のものを使います。
同じ日に同じ会話を貼り直した場合は、何も増えません。

会話の原文はデータベースに保存しません。まとめを作ったら捨てます。

## 日付の上書き（開発用）

`APP_TODAY=YYYY-MM-DD` を設定すると、その日を「今日」として動きます。サーバーを起動し直すと反映されます。

```bash
APP_TODAY=2026-12-07 npm start                  # macOS / Linux
$env:APP_TODAY="2026-12-07"; npm start          # Windows PowerShell
```

`.env` に `APP_TODAY=2026-12-07` と書いても同じです。

確認の手順の例（mock モード）：

1. `APP_TODAY=2026-12-06` で起動し、`evals/cases/01-basic.txt` を貼る。質問が3件できる。
2. 同じ日にもう一度貼る。「新しく増えたものはありません」と出て、何も増えない。
3. `APP_TODAY=2026-12-07` で起動し直して、同じ会話を貼る。3件とも「前にも聞いた（初回 12月6日）」と出る。質問は3件のまま。
4. `evals/cases/04-repeat.txt` を貼ると、言い回しの違う聞き直し1件と、新しい質問1件になる。

## 評価（要約エンジンを直すための土台）

```bash
npm run eval              # すべての見本
npm run eval -- 02        # 名前に「02」を含む見本だけ
LLM_MODE=mock npm run eval  # API を呼ばずに、評価の仕組みだけ確かめる
```

`evals/cases/` の見本をすべて要約エンジンに通し、結果を一覧します。あわせて、次のことを自動で確かめます。

| チェック | 内容 |
|---|---|
| 上限 | 質問3件以内、質問60字以内、答え120字以内・2文以内、概念1〜3個、主張3件以内・80字以内 |
| 質問の近さ | 質問文が、会話の中の自分の発言にどれだけ近いか（文字2-gramの一致率。0.5以上で合格） |
| 概念の再利用 | 出力した概念名のうち、既存の概念名を使った割合（`reuse_concepts` に挙げた名前が使われていれば合格） |
| 期待 | 見本ごとに決めた件数と、聞き直し（`repeat_of`）の正解 |
| 1回目の出力 | スキーマ違反で再試行したら、その違反を表示する |

結果は画面に出し、`evals/results/` にも Markdown と JSON で残します（git の対象外）。
どれかが不合格だと、終了コードは 1 になります。

### 見本の形

`evals/cases/<名前>.txt` が会話のテキストです。同じ名前の、次の2つのファイルは任意です。

- `<名前>.json`：要約エンジンに渡す文脈と期待

  ```json
  {
    "description": "見本の説明",
    "context": {
      "concepts": ["SQLite", "WALモード"],
      "past_questions": [{ "id": "q7", "question": "SQLiteのWALモードって何？" }]
    },
    "user_turns": ["会話の中の自分の発言（質問の近さの比較に使う。なければ会話全体と比べる）"],
    "expect": { "items_min": 1, "items_max": 3, "repeat_of": ["q7"], "reuse_concepts": ["SQLite"] }
  }
  ```

- `<名前>.mock.json`：mock モードで返す固定の結果

### 「このまとめは違う」から見本を増やす手順

1. `.env` を `KEEP_RAW=1` にして起動する。以後、貼り付けた原文が `evals/inbox/<日付>-c<番号>.txt` に残る（git の対象外）。
   番号は、まとめ画面の題の下にある `#番号` と同じです。
2. まとめを見て、違うと思ったら「このまとめは違う」を押す。
3. 印を付けたまとめの一覧は、次のコマンドで出せる。

   ```bash
   node -e "const D=require('better-sqlite3');const d=new D('data/nokoru.db',{readonly:true});console.table(d.prepare('select id, created_on, title from conversations where flagged_wrong=1').all())"
   ```

4. 該当する原文を、見本として移す（例：番号が 12 なら）。

   ```bash
   mv evals/inbox/2026-12-06-c12.txt evals/cases/05-なにが違ったか.txt
   ```

5. 個人的な内容が含まれていないか確かめ、必要なら書き換える（`evals/cases/` は git の対象です）。
6. 必要なら `05-なにが違ったか.json` を作り、期待（正しい件数や `repeat_of` など）を書く。
7. `npm run eval -- 05` で確かめ、`src/engine/prompt.ts` を直す。直したら `PROMPT_VERSION` を上げる。

## 構成

```
src/
  server.ts            Web アプリ（Express）。外部からの受け口もここに足す
  ingest.ts            入口が呼ぶ受け取り口 ingest({ text, source?, title? })。聞き直しの判定と保存
  engine/
    prompt.ts          要約エンジンのプロンプト（版番号 PROMPT_VERSION）
    schema.ts          出力のスキーマ（zod）。AI に渡す JSON Schema もここから作る
    summarize.ts       入力の上限、AI の呼び出し、検証、1回だけの再試行
  llm/
    index.ts           提供元の選択（LLM_MODE、LLM_PROVIDER、LLM_MODEL）。差し替えはここだけ
    anthropic.ts       Claude API（構造化出力）
    mock.ts            API を呼ばない固定の結果
  db.ts                SQLite の表の定義
  repo.ts              画面のための読み書き
  views/               HTML（pages.ts）とアイコン（icons.ts）
public/                CSS と、画面の小さな JS、アイコン画像
                       見出しの和文フォント（Zen Kaku Gothic New）は npm のパッケージから配信する。外部のサイトには取りに行かない
evals/                 評価（cases/ に見本、run.ts が本体）
test/                  単体テスト（npm test）
```

### 入口や要約エンジンを差し替えるには

- 入口を増やす：新しい経路から `ingest({ text, source, title, entry })` を呼ぶだけです。要約エンジンは変えません。
- AI の提供元を増やす：`src/llm/` に `LlmProvider` を満たすモジュールを足し、`src/llm/index.ts` の `getProvider()` に1行足します。
- モデルを変える：`.env` の `LLM_MODEL` を変えます。

## 環境変数

| 名前 | 既定 | 内容 |
|---|---|---|
| `LLM_MODE` | `live` | `mock` にすると API を呼ばない |
| `LLM_PROVIDER` | `anthropic` | AI の提供元 |
| `LLM_MODEL` | `claude-haiku-5-5` | 要約に使うモデル |
| `ANTHROPIC_API_KEY` | なし | Anthropic の API キー |
| `KEEP_RAW` | `0` | `1` で原文を `evals/inbox/` に残す |
| `APP_TODAY` | なし | 今日の日付の上書き（YYYY-MM-DD） |
| `PORT` | `3000` | 待ち受けポート |
| `HOST` | `127.0.0.1` | 待ち受けるアドレス |
| `DB_PATH` | `data/nokoru.db` | データベースのファイル |

## テスト

```bash
npm test          # 単体テスト（mock と偽の提供元で動く。API は呼ばない）
npm run typecheck # 型チェック
```
