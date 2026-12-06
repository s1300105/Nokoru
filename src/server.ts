import express from "express";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { ROOT, config, isDateString, today } from "./config.js";
import { getDb, type DB } from "./db.js";
import { SummaryError } from "./engine/summarize.js";
import { ingest } from "./ingest.js";
import type { LlmProvider } from "./llm/index.js";
import { addReview, getDay, questionExists, toggleFlag } from "./repo.js";
import { dayPage, ingestPage, notFoundPage } from "./views/pages.js";

export interface AppDeps {
  db?: DB;
  provider?: LlmProvider;
}

/**
 * Web アプリ。あとで外部からの受け口（MCP など）を足すときも、ここに経路を足す。
 */
export function createApp(deps: AppDeps = {}) {
  const db = () => deps.db ?? getDb();
  const app = express();
  app.disable("x-powered-by");
  app.use("/static", express.static(path.join(ROOT, "public")));
  // 見出し用の和文フォント（アプリに同梱。外部のサイトには取りに行かない）
  app.use(
    "/static/fonts/zen-kaku-gothic-new",
    express.static(path.join(ROOT, "node_modules", "@fontsource", "zen-kaku-gothic-new"), { maxAge: "30d" }),
  );

  app.get("/", (_req, res) => {
    res.redirect("/ingest");
  });

  // ── 入口：貼り付け ──────────────────────────────
  app.get("/ingest", (_req, res) => {
    res.type("html").send(ingestPage({ todayStr: today() }));
  });

  app.post("/ingest", express.urlencoded({ extended: false, limit: "20mb" }), async (req, res) => {
    const text = typeof req.body?.text === "string" ? req.body.text : "";
    try {
      const result = await ingest({ text, entry: "paste" }, { db: db(), provider: deps.provider });
      if (result.status === "duplicate") {
        res.redirect(303, `/day/${result.date}?notice=dup`);
      } else {
        res.redirect(303, `/day/${result.date}#c${result.conversationId}`);
      }
    } catch (err) {
      const message =
        err instanceof SummaryError ? err.userMessage : `思わぬエラーで、まとめられませんでした：${String(err)}`;
      if (!(err instanceof SummaryError)) console.error(err);
      res.status(err instanceof SummaryError ? 422 : 500).type("html").send(ingestPage({ todayStr: today(), text, error: message }));
    }
  });

  // ── まとめ（日付別） ─────────────────────────────
  app.get("/day", (_req, res) => {
    res.redirect(`/day/${today()}`);
  });

  app.get("/day/:date", (req, res) => {
    const date = req.params.date;
    if (!isDateString(date)) {
      res.status(404).type("html").send(notFoundPage(today()));
      return;
    }
    const notice =
      req.query.notice === "dup"
        ? "この会話の質問は、今日すでにまとめてあります。新しく増えたものはありません。"
        : undefined;
    res.type("html").send(dayPage({ date, todayStr: today(), conversations: getDay(db(), date), notice }));
  });

  // ── 画面から呼ぶ小さな API ───────────────────────
  app.post("/api/questions/:id/review", express.json(), (req, res) => {
    const id = Number(req.params.id);
    const result = req.body?.result;
    if (!Number.isInteger(id) || !questionExists(db(), id) || (result !== "remembered" && result !== "forgot")) {
      res.status(400).json({ ok: false });
      return;
    }
    addReview(db(), id, result, today());
    res.json({ ok: true });
  });

  app.post("/api/conversations/:id/flag", (req, res) => {
    const flagged = toggleFlag(db(), Number(req.params.id));
    if (flagged === undefined) {
      res.status(404).json({ ok: false });
      return;
    }
    res.json({ ok: true, flagged });
  });

  app.use((_req, res) => {
    res.status(404).type("html").send(notFoundPage(today()));
  });

  return app;
}

// 直接起動されたときだけ待ち受ける
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const port = config.port;
  const mode = process.env.LLM_MODE === "mock" ? "mock（API を呼びません）" : `${process.env.LLM_PROVIDER || "anthropic"} / ${process.env.LLM_MODEL || "claude-haiku-5-5"}`;
  // 既定ではこの PC からしか開けない（認証がないため）
  const host = process.env.HOST || "127.0.0.1";
  createApp().listen(port, host, () => {
    console.log(`Nokoru: http://localhost:${port}`);
    console.log(`  今日の日付: ${today()}${process.env.APP_TODAY ? "（APP_TODAY で上書き中）" : ""}`);
    console.log(`  要約エンジン: ${mode}`);
    if (config.keepRaw) console.log("  KEEP_RAW=1: 原文を evals/inbox/ に残します");
  });
}
