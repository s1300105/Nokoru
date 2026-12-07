import express, { type Request, type Response } from "express";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { ROOT, config, isDateString, today } from "./config.js";
import { getDb, type DB } from "./db.js";
import { EngineError } from "./engine/integrate.js";
import { ingest } from "./ingest.js";
import type { LlmProvider } from "./llm/index.js";
import { BRIEF_SECTIONS, buildBrief, briefOptions, type BriefSection } from "./repo/brief.js";
import { getGraph } from "./repo/graph.js";
import { getDay, getNode, getOrganize, listMountains, nodeExists, pendingCount } from "./repo/read.js";
import {
  InputError,
  addPart,
  autoPlace,
  createEdge,
  logEvent,
  placePart,
  rejectEdge,
  renameMountain,
  reverseEdge,
  setEdgeType,
  setOwnSummary,
  toggleFlag,
  toggleStar,
} from "./repo/write.js";
import { notFoundPage } from "./views/notfound.js";
import { dayPage } from "./views/day.js";
import { ingestPage } from "./views/ingest.js";
import { mapPage } from "./views/map.js";
import { nodePage } from "./views/node.js";
import { organizePage } from "./views/organize.js";

export interface AppDeps {
  db?: DB;
  provider?: LlmProvider;
}

/** Web アプリ。あとで外部からの受け口（コネクタなど）を足すときも、ここに経路を足す */
export function createApp(deps: AppDeps = {}) {
  const db = () => deps.db ?? getDb();
  const app = express();
  app.disable("x-powered-by");
  app.use("/static", express.static(path.join(ROOT, "public")));
  // 見出し用の和文フォントと地図の描画ライブラリ（アプリに同梱。外部のサイトには取りに行かない）
  app.use(
    "/static/fonts/zen-kaku-gothic-new",
    express.static(path.join(ROOT, "node_modules", "@fontsource", "zen-kaku-gothic-new"), { maxAge: "30d" }),
  );
  app.get("/static/vendor/cytoscape.min.js", (_req, res) => {
    res.sendFile(path.join(ROOT, "node_modules", "cytoscape", "dist", "cytoscape.min.js"), { maxAge: "30d" });
  });

  const common = () => ({ todayStr: today(), pending: pendingCount(db()) });
  const notFound = (res: Response) => res.status(404).type("html").send(notFoundPage(common()));

  app.get("/", (_req, res) => {
    res.redirect("/ingest");
  });

  // ── 入れる：貼り付け ─────────────────────────────
  app.get("/ingest", (_req, res) => {
    res.type("html").send(ingestPage(common()));
  });

  app.post("/ingest", express.urlencoded({ extended: false, limit: "20mb" }), async (req, res) => {
    const text = typeof req.body?.text === "string" ? req.body.text : "";
    try {
      const result = await ingest({ text, entry: "paste" }, { db: db(), provider: deps.provider });
      if (result.status === "duplicate") res.redirect(303, `/day/${result.date}?notice=dup`);
      else res.redirect(303, `/day/${result.date}#c${result.conversationId}`);
    } catch (err) {
      const known = err instanceof EngineError;
      if (!known) console.error(err);
      const message = known ? err.userMessage : `思わぬエラーで、取り込めませんでした：${String(err)}`;
      res.status(known ? 422 : 500).type("html").send(ingestPage({ ...common(), text, error: message }));
    }
  });

  // ── 今日：どのノードの何が増え、何が変わったか ─────────
  app.get("/day", (_req, res) => {
    res.redirect(`/day/${today()}`);
  });

  app.get("/day/:date", (req, res) => {
    const date = req.params.date;
    if (!isDateString(date)) return notFound(res);
    const notice = req.query.notice === "dup" ? "この会話は、今日すでに取り込んであります。新しく増えたものはありません。" : undefined;
    res.type("html").send(dayPage({ ...common(), date, conversations: getDay(db(), date), notice }));
  });

  // ── ノード ─────────────────────────────────────
  app.get("/nodes/:id", (req, res) => {
    const id = Number(req.params.id);
    const node = Number.isInteger(id) ? getNode(db(), id) : undefined;
    if (!node) return notFound(res);
    // 画面の中身の入れ替え（x-soft）は開いた回数に数えない
    if (!req.get("x-soft")) logEvent(db(), "node_open", today(), { nodeId: id });
    const brief = briefOptions(db(), id)!;
    const briefText = buildBrief(db(), id, { sections: brief.sections, related: brief.related.filter((r) => r.checked).map((r) => r.id) })!;
    const others = listMountains(db()).flatMap((m) => m.nodes.map((n) => ({ id: n.id, title: n.title, mountain: m.name })));
    res.type("html").send(nodePage({ ...common(), node, brief, briefText, others }));
  });

  // ── 整理と地図 ───────────────────────────────────
  app.get("/organize", (_req, res) => {
    res.type("html").send(organizePage({ ...common(), view: getOrganize(db()) }));
  });

  app.get("/map", (_req, res) => {
    res.type("html").send(mapPage({ ...common(), mountains: listMountains(db()) }));
  });

  // ── 画面から呼ぶ小さな API ───────────────────────
  const api = express.Router();
  api.use(express.json({ limit: "64kb" }));
  const idParam = (req: Request) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) throw new InputError("番号が正しくありません");
    return id;
  };
  const handle = (fn: (req: Request) => unknown) => (req: Request, res: Response) => {
    try {
      res.json({ ok: true, ...((fn(req) as object) ?? {}) });
    } catch (err) {
      if (err instanceof InputError) res.status(400).json({ ok: false, error: err.message });
      else {
        console.error(err);
        res.status(500).json({ ok: false, error: "思わぬエラーが起きました" });
      }
    }
  };
  const str = (v: unknown) => (typeof v === "string" ? v : "");

  api.post("/parts/:id/place", handle((req) => {
    const nodeId = req.body?.nodeId;
    const to = nodeId === null ? null : { nodeId: Number(nodeId), slot: str(req.body?.slot) };
    placePart(db(), idParam(req), to, today());
  }));
  api.post("/nodes/:id/auto", handle((req) => ({ placed: autoPlace(db(), idParam(req), today()) })));
  api.post("/nodes/:id/star", handle((req) => toggleStar(db(), idParam(req), today())));
  api.post("/nodes/:id/summary", handle((req) => ({ text: setOwnSummary(db(), idParam(req), str(req.body?.text), today()) })));
  api.post("/nodes/:id/parts", handle((req) => ({ id: addPart(db(), idParam(req), str(req.body?.slot), str(req.body?.text), today()) })));
  api.get("/nodes/:id/brief", handle((req) => {
    const id = idParam(req);
    if (!nodeExists(db(), id)) throw new InputError("ノードが見つかりません");
    const valid = new Set<string>(BRIEF_SECTIONS.map((s) => s.id));
    const sections = str(req.query.sections).split(",").filter((s): s is BriefSection => valid.has(s));
    const related = str(req.query.related).split(",").map(Number).filter((n) => Number.isInteger(n) && n > 0);
    return { text: buildBrief(db(), id, { sections, related }) };
  }));
  api.post("/edges/:id", handle((req) => {
    const id = idParam(req);
    const action = req.body?.action;
    if (action === "type") setEdgeType(db(), id, req.body?.type, today());
    else if (action === "reverse") reverseEdge(db(), id, today());
    else if (action === "reject") rejectEdge(db(), id, today());
    else throw new InputError("操作が正しくありません");
  }));
  api.post("/edges", handle((req) => ({ id: createEdge(db(), Number(req.body?.a), Number(req.body?.b), req.body?.type, today()) })));
  api.post("/mountains/:id/name", handle((req) => ({ name: renameMountain(db(), idParam(req), str(req.body?.name), today()) })));
  api.post("/conversations/:id/flag", handle((req) => {
    const flagged = toggleFlag(db(), idParam(req), today());
    if (flagged === undefined) throw new InputError("会話が見つかりません");
    return { flagged };
  }));
  // 画面の上だけで起きること（枠を開けた、コピーした）の記録
  api.post("/events", handle((req) => {
    const kind = req.body?.kind;
    if (kind !== "slot_reveal" && kind !== "brief_copy" && kind !== "question_copy") throw new InputError("記録の種類が正しくありません");
    const nodeId = Number(req.body?.nodeId);
    if (!Number.isInteger(nodeId) || !nodeExists(db(), nodeId)) throw new InputError("ノードが見つかりません");
    const detail = req.body?.detail && typeof req.body.detail === "object" ? req.body.detail : {};
    logEvent(db(), kind, today(), { nodeId, detail });
  }));
  api.get("/graph", handle((req) => {
    const focus = str(req.query.focus)
      .split(",")
      .map(Number)
      .filter((n) => Number.isInteger(n) && n > 0);
    return getGraph(db(), today(), focus.length ? focus : undefined);
  }));
  app.use("/api", api);

  app.use((_req, res) => {
    notFound(res);
  });
  return app;
}

// 直接起動されたときだけ待ち受ける
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  // 古い Node.js では SQLite の部品が落ちて、何も言わずに止まることがある。先に知らせる
  if (Number(process.versions.node.split(".")[0]) < 22) {
    console.error(`Node.js 22 以上が必要です（今は ${process.version}）。README の「Node.js を用意する」を見てください。`);
    process.exit(1);
  }
  const port = config.port;
  const mode =
    process.env.LLM_MODE === "mock"
      ? "mock（API を呼びません。samples/ の会話を貼ると決まった結果になります）"
      : `${process.env.LLM_PROVIDER || "anthropic"} / ${process.env.LLM_MODEL || "claude-haiku-5-5"}`;
  // 既定ではこの PC からしか開けない（認証がないため）
  const host = process.env.HOST || "127.0.0.1";
  // Express 5 は、待ち受けに失敗したときもこの関数を呼ぶ（ポートがほかで使われているときなど）
  createApp().listen(port, host, (err?: NodeJS.ErrnoException) => {
    if (err) {
      console.error(
        err.code === "EADDRINUSE"
          ? `ポート ${port} はほかのプログラムが使っています。.env の PORT を変えるか、そのプログラムを止めてください。`
          : `サーバーを起動できませんでした: ${err.message}`,
      );
      process.exit(1);
    }
    console.log(`Nokoru: http://localhost:${port}`);
    console.log(`  今日の日付: ${today()}${process.env.APP_TODAY ? "（APP_TODAY で上書き中）" : ""}`);
    console.log(`  要約エンジン: ${mode}`);
    console.log(`  データ: ${config.dbPath}`);
  });
}
