import express, { type NextFunction, type Request, type Response } from "express";
import { AsyncLocalStorage } from "node:async_hooks";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { nodeAnalysis } from "./analysis/nodeRel.js";
import * as auth from "./auth.js";
import { themeBrief, themeList } from "./analysis/themes.js";
import { config, md, ROOT, today } from "./config.js";
import { advance, cleanConv, jobView, stage, start, upload } from "./convs/bulk.js";
import { hiddenStub } from "./convs/filler.js";
import { extendConv, importConv, type Ctx } from "./convs/importer.js";
import { EXT_ZIP, extensionZip } from "./extzip.js";
import { ParseError, parsePaste, parseShared, type RawConv, type RawTurn } from "./convs/parse.js";
import { markFiller } from "./convs/filler.js";
import { deleteConvs, readTurns } from "./convs/store.js";
import { coreDb, DB, groupDb, kvGet, kvSet, personalDb } from "./db.js";
export { coreDb, groupDb, personalDb };
import { backendFrom, type Backend } from "./sql.js";
import { dot, embedder, fromBlob, prepareEmbedder } from "./embed.js";
import * as group from "./group.js";
import { isLang, lang, t } from "./i18n.js";
import { pickLang, withLang } from "./lang.js";
import { answerItem, getQuiz, listQuiz, noteFromItem, startConvQuiz, startQuiz } from "./quiz.js";
import { createLlm, LimitError, LlmError, type Llm } from "./llm/index.js";
import { logEvent, saveFeedback } from "./log.js";
import { cleanJoin, mailerFromEnv, resetMail, verifyMail, type Mailer } from "./mail.js";
import { chooseParent, fold, hide, mapView, merge, moveNode, moveTheme, moveToTheme, recordImport, undo, UserError } from "./map.js";
import { cleanLink, createNote, deleteNote, getNote, kindName, listNotes, saveNote, updateNote, type Link, type NoteIn } from "./notes.js";
import { syncEmbeddings } from "./reembed.js";
import { ensureDataKey } from "./secret.js";
import { addKind, deleteKind, deleteTemplate, listKinds, listTemplates, restoreKind, restoreTemplate, updateKind, updateTemplate, saveTemplate } from "./templates.js";
import { isFull, limitsFromEnv, limitsLine, metered, type Limits } from "./usage.js";
import { tracker } from "./stats.js";
import { reserveSignup, signupLimitsFromEnv, signupLine, type SignupLimits } from "./signup.js";
import { sampleEntrance } from "./sample/guest.js";

/** Vercel の上で動いているか */
const ON_VERCEL = !!process.env.VERCEL;

export interface AppDeps {
  /** データベース（本番は Postgres、手元と試験は PGlite） */
  backend: Backend;
  llm: Llm;
  /** 今日の日付（試しのデータや試験で動かすため） */
  today?: () => string;
  /** ログインして使う。false なら、画面が送るメンバー（A・B・C さん）で使う（試しのデータ・試験） */
  auth?: boolean;
  /** メールの送り方（パスワードを決め直すリンクを送る）。なければ送らず、画面は運営者に頼むよう案内する */
  mailer?: Mailer | null;
  /** AI の利用の上限（1人1日・全体1日）。なければ上限なし（ログインせずに使うとき・試験） */
  limits?: Limits | null;
  /** 今の時刻（上限の日の区切りを、試験で進めるため） */
  now?: () => Date;
  /** 登録したメールアドレスを、届いたリンクで確かめてからログインさせる（mailer があるときだけ） */
  verify?: boolean;
  /** 登録の上限（同じ接続元から・全体）。なければ上限なし（試験） */
  signups?: SignupLimits | null;
  /** ログインせずに見るお試し（src/sample/guest.ts）を受ける。画面が x-sample を送ったリクエストを、見本に回す */
  samples?: boolean;
  /** お試しの見本の Wakeline として作る（画面の組み立てをしない） */
  guest?: boolean;
}

/** 画面の部品（web/）を1つのファイルにまとめる */
async function bundle(): Promise<{ js: string; css: string }> {
  const { build } = await import("esbuild");
  const r = await build({
    entryPoints: [path.join(ROOT, "web", "main.tsx")],
    bundle: true,
    write: false,
    format: "esm",
    jsx: "automatic",
    jsxImportSource: "preact",
    target: "es2022",
    minify: process.env.NODE_ENV === "production",
    outdir: "out",
    logLevel: "silent",
  });
  const js = r.outputFiles.find((f) => f.path.endsWith(".js"))!.text;
  const css = r.outputFiles.find((f) => f.path.endsWith(".css"))?.text ?? "";
  return { js, css };
}

export async function createApp(deps: AppDeps) {
  const { backend } = deps;
  const day = deps.today ?? today;

  const authOn = deps.auth === true;
  const mailer = deps.mailer ?? null;
  // メールアドレスを確かめるか（メールを送れるときだけ。送れなければ、今までどおり確かめずに使う）
  const verifyOn = authOn && !!mailer && deps.verify === true;
  // メンバーごとの個人のデータ。ログインしていればその人の、していなければ画面が送る x-member（A・B・C さん）の
  const opened = new Map<string, DB>();
  const personal = (m: string) => {
    let d = opened.get(m);
    if (!d) opened.set(m, (d = personalDb(backend, m)));
    return d;
  };
  // プロジェクト：一覧と、プロジェクトごとのデータ
  const pdb = coreDb(backend);
  await group.ensureProject(pdb);
  const gopened = new Map<number, group.GDB>();
  const gdbOf = (pid: number) => {
    let g = gopened.get(pid);
    if (!g) gopened.set(pid, (g = groupDb(backend, pid)));
    return g;
  };
  const als = new AsyncLocalStorage<{ member: string; db: DB; project: number; user: auth.User | null; projects: { id: number; name: string }[] }>();
  /** 使えるプロジェクト：ログインしていれば、入っているものだけ（リクエストのはじめに読んだもの） */
  const loadProjects = async (user: auth.User | null) => (authOn ? (user ? await auth.projectsOf(pdb, user.id) : []) : await group.listProjects(pdb));
  const myProjects = () => als.getStore()?.projects ?? [];
  /** 送られてきたプロジェクトの番号。なければ（消えていれば）最初のプロジェクト。1つもなければ 0 */
  const projectOf = (v: unknown, ps = myProjects()) => ps.find((p) => p.id === Number(v))?.id ?? ps[0]?.id ?? 0;
  const me = () => als.getStore()?.member ?? "a";
  // AI の窓口。上限があるときは、呼ぶ前に今の人の回数を数える（src/usage.ts）
  const llm = deps.limits ? metered(deps.llm, pdb, deps.limits, me, deps.now) : deps.llm;
  // 使われ方の記録（ログインして使うときだけ。src/stats.ts）
  const act = authOn ? tracker(pdb, deps.now) : null;
  const cur = () => als.getStore()?.db ?? personal("a");
  // ルートの中の db は、今のメンバーの個人のデータ
  const db = new Proxy(personal("a"), {
    get(_t, k) {
      const real = cur();
      const v = Reflect.get(real, k, real);
      return typeof v === "function" ? v.bind(real) : v;
    },
  });
  const ctx = (): Ctx => ({ db: cur(), llm, today: day(), onSaved: act ? () => act.mark(me(), "add") : undefined });
  const gctx = (project = als.getStore()?.project ?? projectOf(null)): group.GCtx => {
    if (!project) throw new UserError(t("まだプロジェクトがありません。プロジェクトを作るか、招待リンクから入ってください。"));
    return { g: gdbOf(project), pid: project, me: me(), llm, today: day(), personal };
  };
  // Vercel では npm run build で public/ に組み立ててあり、そこから配られる
  const assets = ON_VERCEL || deps.guest ? null : await bundle();
  const app = express();
  app.disable("x-powered-by");
  // Vercel では前に中継があるので、https かどうかを中継の見出しから読む（ログインのクッキーに Secure を付けるため）
  if (ON_VERCEL) app.set("trust proxy", true);
  // ログインせずに見るお試し：x-sample のついたリクエストは、見本に回す（見るだけ）
  if (deps.samples) app.use(sampleEntrance(createApp, day));
  app.use("/api", express.json({ limit: "20mb" }));
  app.use("/api", async (req, res, next) => {
    try {
      const want = req.get("x-project") ?? req.query.project;
      // 文言の言語：画面が送る x-lang。なければ（ブラウザの拡張）、その人が選んだ言語
      const sent = req.get("x-lang");
      if (!authOn) {
        const h = req.get("x-member") ?? req.query.member;
        const member = group.isMember(h) ? h : "a";
        const projects = await loadProjects(null);
        // ログインなしのときは、画面で選んだ言語をその人のデータに覚えてある（言語を送らないブラウザの拡張は、それを使う）
        const saved = isLang(sent) ? undefined : await kvGet(personal(member), "lang");
        return withLang(pickLang(sent, saved), () => als.run({ member, db: personal(member), project: projectOf(want, projects), user: null, projects }, next));
      }
      // ログインの印（クッキー）。ブラウザの拡張は、会話を送るときだけ鍵で
      const bearer = /^Bearer\s+(\S+)$/i.exec(req.get("authorization") ?? "")?.[1] ?? "";
      const user = bearer && req.path === "/convs/capture" ? await auth.tokenUser(pdb, bearer) : await auth.sessionUser(pdb, auth.readCookie(req.get("cookie"), auth.COOKIE));
      await withLang(pickLang(sent, user?.lang), async () => {
        if (!user && !req.path.startsWith("/auth/")) return void res.status(401).json({ error: bearer ? t("拡張の鍵が違います。Wakeline で作り直してください。") : t("ログインしてください。") });
        if (user && act) await act.open(user.member);
        const projects = await loadProjects(user);
        const names = user ? await auth.nameResolver(pdb) : () => undefined;
        group.names.run(names, () =>
          als.run({ member: user?.member ?? "", db: user ? personal(user.member) : personal("a"), project: user ? projectOf(want, projects) : 0, user, projects }, next),
        );
      });
    } catch (err) {
      next(err);
    }
  });

  /* ───────── ログイン ───────── */
  const userNow = () => {
    const u = als.getStore()?.user;
    if (!u) throw new UserError(t("ログインしてください。"));
    return u;
  };
  const needAuth = () => {
    if (!authOn) throw new UserError(t("ログインせずに使っています。"));
  };
  const signIn = async (req: Request, res: Response, user: auth.User) => {
    const s = await auth.startSession(pdb, user.id);
    res.cookie(auth.COOKIE, s.token, { httpOnly: true, sameSite: "lax", secure: req.secure, maxAge: s.maxAge, path: "/" });
    res.json({ user: { name: user.name, email: user.email }, member: user.member, lang: user.lang });
  };
  app.get("/api/auth/me", async (_req, res) => {
    const u = als.getStore()?.user ?? null;
    res.json({ auth: authOn, user: u ? { name: u.name, email: u.email } : null, member: me(), projects: myProjects().length, extKey: u ? await auth.hasApiToken(pdb, u.id) : false, lang: u?.lang ?? null, mail: !!mailer });
  });
  // 確かめるリンクを送る。送れなかったときも、返事は変えない（理由は記録に残す）
  const sendVerify = async (email: unknown, join: unknown) => {
    const r = await auth.newVerify(pdb, email);
    if (r && mailer) await mailer(verifyMail(r.email, r.token, cleanJoin(join))).catch((e: unknown) => console.error(`[mail] ${e instanceof Error ? e.message : String(e)}`));
  };
  app.post("/api/auth/register", async (req, res) => {
    needAuth();
    const body = req.body ?? {};
    // 人には見えない欄。埋まっていれば、自動で登録するプログラム
    if (String(body.website ?? "").trim()) throw new UserError(t("登録できませんでした。"));
    // 登録の上限（同じ接続元から・全体）。登録できなかったら、数えた分を戻す
    const release = deps.signups ? await reserveSignup(pdb, deps.signups, req.ip ?? "", deps.now?.()) : null;
    let user: auth.User;
    try {
      user = await auth.register(pdb, body, lang(), !verifyOn);
    } catch (e) {
      await release?.();
      throw e;
    }
    if (!verifyOn) return signIn(req, res, user);
    // メールアドレスを確かめるまでは、ログインさせない
    await sendVerify(user.email, body.join);
    res.json({ verify: true, email: user.email });
  });
  // 言語を切り替えたとき：選んだ言語を覚える（ほかの端末と、ブラウザの拡張で使う）
  app.post("/api/lang", async (req, res) => {
    const l = req.body?.lang;
    if (!isLang(l)) throw new UserError(t("言語を選んでください。"));
    const u = als.getStore()?.user;
    if (u) await auth.setUserLang(pdb, u.id, l);
    else if (!authOn) await kvSet(db, "lang", l);
    res.json({ lang: l });
  });
  app.post("/api/auth/login", async (req, res) => {
    needAuth();
    const r = await auth.login(pdb, req.body ?? {}, verifyOn);
    // まだ確かめていない：ログインさせず、画面で「もう一度送る」を出す
    if ("unverified" in r) return void res.json({ verify: true, email: r.unverified, again: true });
    await signIn(req, res, r);
  });
  app.post("/api/auth/logout", async (req, res) => {
    needAuth();
    await auth.endSession(pdb, auth.readCookie(req.get("cookie"), auth.COOKIE));
    res.clearCookie(auth.COOKIE, { httpOnly: true, sameSite: "lax", secure: req.secure, path: "/" });
    res.json({ ok: true });
  });
  // パスワードを忘れたとき：決め直すリンクをメールで送る。登録されていないアドレスでも、同じ返事をする
  // （登録の画面は「登録されています」と答えるので、登録があるかどうかまでは隠していない。返事にかかる時間はそろえていない）
  app.post("/api/auth/forgot", async (req, res) => {
    needAuth();
    if (!mailer) throw new UserError(t("メールを送る設定がまだありません。運営者に、パスワードを決め直すリンクを頼んでください。"));
    const r = await auth.forgot(pdb, req.body?.email);
    // 送れなかったときも、返事は変えない（理由は記録に残す）
    if (r) await mailer(resetMail(r.email, r.token)).catch((e: unknown) => console.error(`[mail] ${e instanceof Error ? e.message : String(e)}`));
    res.json({ ok: true });
  });
  // リンクを開いたとき：使えるリンクか（リンクの印は、URL ではなく本文で受け取る）
  app.post("/api/auth/reset/check", async (req, res) => {
    needAuth();
    res.json({ email: (await auth.resetOwner(pdb, req.body?.token)).email });
  });
  // 新しいパスワードにする（ログインはさせない。新しいパスワードで、ふつうにログインしてもらう）
  app.post("/api/auth/reset", async (req, res) => {
    needAuth();
    await auth.resetPassword(pdb, req.body ?? {});
    res.json({ ok: true });
  });
  // 確かめるリンクをもう一度送る。いない人・確かめ済みの人・送りすぎでも、同じ返事をする
  app.post("/api/auth/verify/send", async (req, res) => {
    needAuth();
    if (!verifyOn) throw new UserError(t("メールアドレスの確かめは使っていません。"));
    await sendVerify(req.body?.email, req.body?.join);
    res.json({ ok: true });
  });
  // 確かめるリンクを開いたとき：使えるリンクか（リンクの印は、URL ではなく本文で受け取る）
  app.post("/api/auth/verify/check", async (req, res) => {
    needAuth();
    res.json({ email: await auth.verifyOwner(pdb, req.body?.token) });
  });
  // 「確定する」を押したとき（ログインはさせない。ふつうにログインしてもらう）
  app.post("/api/auth/verify", async (req, res) => {
    needAuth();
    res.json({ email: await auth.verifyEmail(pdb, req.body?.token) });
  });
  // ブラウザの拡張の鍵を作る（作り直すと前の鍵は使えない）
  app.post("/api/ext-key", async (_req, res) => {
    needAuth();
    res.json({ key: await auth.newApiToken(pdb, userNow().id) });
  });
  // 招待リンク：プロジェクトのメンバーが作る。開いた人は、ログインしてから入る
  const memberOf = (pid: number) => {
    if (!myProjects().some((p) => p.id === pid)) throw new UserError(t("このプロジェクトに入っていません。"));
    return pid;
  };
  app.get("/api/projects/:id/invite", async (req, res) => {
    needAuth();
    const pid = memberOf(num(req.params.id));
    res.json({ token: await auth.invite(pdb, pid, userNow().id), members: (await auth.projectMembers(pdb, pid)).map((m) => m.name) });
  });
  app.post("/api/projects/:id/invite", async (req, res) => {
    needAuth();
    res.json({ token: await auth.invite(pdb, memberOf(num(req.params.id)), userNow().id, true) });
  });
  app.get("/api/invites/:token", async (req, res) => {
    needAuth();
    const p = await auth.inviteOf(pdb, req.params.token);
    res.json({ ...p, joined: myProjects().some((x) => x.id === p.id) });
  });
  app.post("/api/invites/:token", async (req, res) => {
    needAuth();
    const p = await auth.inviteOf(pdb, req.params.token);
    await auth.addMember(pdb, p.id, userNow().id);
    res.json({ id: p.id });
  });

  if (assets) {
    app.get("/app.js", async (_req, res) => void res.type("js").send(assets.js));
    app.get("/app.css", async (_req, res) => void res.type("css").send(assets.css));
    // ブラウザの拡張のダウンロード（Vercel では npm run build が public/ に置き、vercel.json の includeFiles でサーバーに入れる）
    app.get(`/${EXT_ZIP}`, async (_req, res) => void res.type("zip").send(Buffer.from(extensionZip())));
  }
  // スマホの「共有」の受け口（manifest の share_target）。画面の「共有されたもの」へ渡す
  app.get("/share", async (req, res) => {
    const qs = req.originalUrl.split("?")[1] ?? "";
    res.redirect(303, `/#/share${qs ? `?${qs}` : ""}`);
  });
  if (!ON_VERCEL) for (const f of ["inter", "noto-sans-jp", "noto-serif-jp"]) app.use(`/fonts/${f}`, express.static(path.join(ROOT, "node_modules", "@fontsource", f), { maxAge: "30d" }));
  app.use(express.static(path.join(ROOT, "public")));

  const num = (v: unknown) => {
    const n = Number(v);
    if (!Number.isInteger(n) || n <= 0) throw new UserError(t("番号が正しくありません。"));
    return n;
  };
  const str = (v: unknown, name: string) => {
    if (typeof v !== "string") throw new UserError(t("{0}がありません。", name));
    return v;
  };

  /* ───────── 全体 ───────── */
  app.get("/api/state", async (_req, res) => {
    const n = async (sql: string) => ((await db.prepare(sql).get()) as { n: number }).n;
    const running = ((await db.prepare("SELECT id FROM jobs WHERE status = 'running' ORDER BY id DESC LIMIT 1").get()) as { id: number } | undefined)?.id ?? null;
    res.json({
      llmMode: llm.mode,
      model: llm.mode === "mock" ? "mock" : config.model,
      embedder: embedder().name,
      today: day(),
      convs: await n("SELECT COUNT(*) n FROM convs WHERE source != 'wakeline'"),
      notes: await n("SELECT COUNT(*) n FROM notes WHERE status = 'saved'"),
      running,
      // 途中の追加が、今日の上限で休んでいるか
      paused: running !== null && !!deps.limits && (await isFull(pdb, me() || "?", "add", deps.limits, (deps.now ?? (() => new Date()))())),
    });
  });

  /* ───────── 地図 ───────── */
  app.get("/api/map", async (_req, res) => void res.json(await mapView(db)));
  app.post("/api/convs/paste", async (req, res) => {
    const text = str(req.body?.text, t("聞いたこと")).trim();
    if (!text) throw new UserError(t("貼り付ける聞いたことが空です。"));
    const r = await importConv(ctx(), parsePaste(text, day()), { mask: req.body?.mask !== false });
    const op = r.status === "saved" ? await recordImport(db, r.ref) : null;
    await logEvent(db, "import-paste", r.status);
    res.json({ ...r, op });
  });
  /**
   * ブラウザの拡張・スマホの共有から送られた会話。
   * turns があれば発言ごと（ページのアドレスで同じ会話を見分け、もう一度送ると増えた発言だけ足す）。
   * なければ text（選んだところ・共有された文）を、目印で分けるか、AI の答えとして読む。
   */
  app.post("/api/convs/capture", async (req, res) => {
    const b = (req.body ?? {}) as { turns?: unknown; text?: unknown; title?: unknown; url?: unknown; ai?: unknown };
    const title = String(b.title ?? "").slice(0, 300);
    const turns: RawTurn[] = (Array.isArray(b.turns) ? b.turns : [])
      .slice(0, 1000)
      .map((t: { role?: unknown; text?: unknown }) => ({ role: t?.role === "user" ? ("user" as const) : ("ai" as const), text: String(t?.text ?? "").trim() }))
      .filter((t) => t.text);
    const ai = ["ChatGPT", "Claude", "Gemini"].includes(String(b.ai)) ? String(b.ai) : "AI";
    let raw: RawConv;
    let extId: string | undefined;
    if (turns.length) {
      // 同じ会話かどうかは、アドレスの ? と # より前で見る
      extId = String(b.url ?? "").split(/[?#]/)[0]!.slice(0, 300) || undefined;
      raw = { source: "capture", ai, extId, title, day: day(), turns: markFiller(turns) };
    } else {
      const text = String(b.text ?? "").trim();
      if (!text) throw new UserError(t("送られた会話が空です。"));
      raw = parseShared(text.slice(0, 200000), title, day());
      // 選んだ文に「ChatGPT：」などの目印がなければ、拡張が送ってきたページの AI の名前にする
      if (raw.ai === "AI") raw.ai = ai;
    }
    if (extId) {
      const had = (await db.prepare("SELECT id FROM convs WHERE source = 'capture' AND ext_id = ?").get(extId)) as { id: number } | undefined;
      if (had) {
        const added = await extendConv(ctx(), had.id, raw);
        await logEvent(db, "import-capture", added ? "extended" : "duplicate");
        return void res.json({ status: added ? "extended" : "duplicate", id: had.id, added });
      }
    }
    const r = await importConv(ctx(), raw, { mask: true });
    const op = r.status === "saved" ? await recordImport(db, r.ref) : null;
    await logEvent(db, "import-capture", r.status);
    res.json({ ...r, op });
  });
  // 地図にファイルを落としたとき：画面がファイルを読み、会話が1件ならここへ送る（たくさんなら「はじめての取り込み」へ）
  app.post("/api/convs/one", async (req, res) => {
    const conv = cleanConv(req.body?.conv);
    if (!conv) throw new UserError(t("送られた会話の形が違います。"));
    const r = await importConv(ctx(), conv, { mask: true });
    const op = r.status === "saved" ? await recordImport(db, r.ref) : null;
    res.json({ ...r, op });
  });
  app.post("/api/map/merge", async (req, res) => void res.json({ op: await merge(db, str(req.body?.from, t("聞いたこと")), str(req.body?.to, t("聞いたこと"))) }));
  app.post("/api/map/hide", async (req, res) => void res.json({ op: await hide(db, str(req.body?.ref, t("聞いたこと"))) }));
  app.post("/api/map/parent", async (req, res) => void res.json({ op: await chooseParent(db, str(req.body?.ref, t("ノード")), req.body?.parent ? str(req.body.parent, t("親")) : null) }));
  app.post("/api/map/move", async (req, res) => {
    await moveNode(db, str(req.body?.ref, t("ノード")), Number(req.body?.x), Number(req.body?.y));
    res.json({ ok: true });
  });
  app.post("/api/map/theme-pos", async (req, res) => {
    await moveTheme(db, num(req.body?.theme), Number(req.body?.cx), Number(req.body?.cy));
    res.json({ ok: true });
  });
  app.post("/api/map/theme", async (req, res) =>
    void res.json({ op: await moveToTheme(db, str(req.body?.ref, t("ノード")), num(req.body?.theme), Number(req.body?.x), Number(req.body?.y)) }),
  );
  app.post("/api/map/fold", async (req, res) => {
    await fold(db, str(req.body?.ref, t("ノード")), !!req.body?.folded);
    res.json({ ok: true });
  });
  app.post("/api/ops/:id/undo", async (req, res) => {
    await undo(db, num(req.params.id));
    res.json({ ok: true });
  });
  app.get("/api/map/analysis/:ref", async (req, res) => void res.json({ lines: await nodeAnalysis(ctx(), req.params.ref) }));

  /* ───────── はじめての取り込み ───────── */
  // 画面が読んだファイルの会話を、何回かに分けて受け取る（サーバーは一度に大きなものを受け取れないため）
  app.post("/api/import/upload", async (req, res) => {
    res.json(await upload(db, req.body?.job ? num(req.body.job) : null, req.body?.source, req.body?.convs));
  });
  app.post("/api/import/:id/stage", async (req, res) => {
    res.json(await stage(ctx(), num(req.params.id)));
  });
  app.post("/api/import/:id/start", async (req, res) => {
    const keys = Array.isArray(req.body?.keys) ? (req.body.keys as unknown[]).map(String) : [];
    if (!keys.length) throw new UserError(t("追加するテーマを1つ以上選んでください。"));
    res.json(await start(ctx(), num(req.params.id), { keys, period: String(req.body?.period ?? "all"), mask: req.body?.mask !== false }));
  });
  // 画面が様子を聞きに来るたびに、少し進める（サーバーは返事のあとに処理を続けられないため）。
  // 利用の上限で休んでいるときは、その理由を paused に入れる（画面は聞きに来るのをやめ、次に開いたときに続きから進む）
  const stepJob = async (id: number) => {
    const paused = await advance(ctx(), id);
    const v = await jobView(db, id);
    return v && { ...v, paused };
  };
  app.get("/api/import/latest", async (_req, res) => {
    const j = (await db.prepare("SELECT id FROM jobs WHERE status NOT IN ('uploading', 'staged') ORDER BY id DESC LIMIT 1").get()) as { id: number } | undefined;
    res.json(j ? await stepJob(j.id) : null);
  });
  app.get("/api/import/:id", async (req, res) => {
    const v = await stepJob(num(req.params.id));
    if (!v) throw new UserError(t("追加の処理が見つかりません。"));
    res.json(v);
  });

  /* ───────── 取り込んだ会話 ───────── */
  app.get("/api/convs", async (_req, res) => {
    const noted = new Set(((await db.prepare("SELECT nc.conv_id FROM note_convs nc JOIN notes n ON n.id = nc.note_id WHERE n.status = 'saved'").all()) as { conv_id: number }[]).map((r) => r.conv_id));
    const convs = (
      (await db.prepare("SELECT id, title, ai, source, day, theme_id FROM convs WHERE hidden = 0 AND merged_into IS NULL AND source != 'wakeline' ORDER BY day DESC, id DESC").all()) as {
        id: number;
        title: string;
        ai: string;
        source: string;
        day: string;
        theme_id: number | null;
      }[]
    ).map((c) => ({ id: c.id, title: c.title, ai: c.ai, source: c.source, day: c.day, theme: c.theme_id, open: !noted.has(c.id) }));
    const themes = ((await db.prepare("SELECT id, name FROM themes ORDER BY id").all()) as { id: number; name: string }[])
      .map((t) => {
        return { id: t.id, name: t.name, conv: convs.filter((c) => c.theme === t.id).length };
      })
      .filter((t) => t.conv > 0)
      .sort((a, b) => b.conv - a.conv);
    res.json({ themes, convs });
  });
  app.get("/api/convs/:id", async (req, res) => {
    const id = num(req.params.id);
    const c = (await db.prepare("SELECT id, title, summary, ai, source, day, theme_id FROM convs WHERE id = ?").get(id)) as Record<string, unknown> | undefined;
    if (!c) throw new UserError(t("聞いたことが見つかりません。"));
    const turns = (await readTurns(db, id)).map((t) => ({ id: t.id, role: t.role, text: t.hide ? hiddenStub(t.hide, t.text) : t.text, hide: t.hide }));
    res.json({ ...c, turns });
  });
  app.get("/api/convs/:id/past", async (req, res) => {
    // 前に自分で書いたことを探す：この会話の自分の発言に近い、過去のノートの記述
    const id = num(req.params.id);
    const c = (await db.prepare("SELECT day FROM convs WHERE id = ?").get(id)) as { day: string } | undefined;
    if (!c) throw new UserError(t("聞いたことが見つかりません。"));
    const { ensurePartEmbs } = await import("./notes.js");
    await ensurePartEmbs(db);
    const parts = (
      (await db
        .prepare(
          `SELECT p.kind, p.label, p.text, p.emb, n.id AS nid, n.title, n.day FROM parts p JOIN notes n ON n.id = p.note_id
           WHERE n.status = 'saved' AND n.day <= ? AND p.emb IS NOT NULL AND p.text != '' AND p.kind NOT IN ('tl', 'goal')
           AND n.id NOT IN (SELECT note_id FROM note_convs WHERE conv_id = ?)`,
        )
        .all(c.day, id)) as { kind: string; label: string; text: string; emb: Buffer; nid: number; title: string; day: string }[]
    ).map((p) => ({ ...p, v: fromBlob(p.emb)! }));
    const th = embedder().th.near;
    const out: unknown[] = [];
    for (const turn of (await db.prepare("SELECT id, emb FROM turns WHERE conv_id = ? AND role = 'user' AND hide IS NULL AND emb IS NOT NULL").all(id)) as { id: number; emb: Buffer }[]) {
      const v = fromBlob(turn.emb)!;
      let best: (typeof parts)[number] | null = null;
      let bs = th;
      for (const p of parts) {
        const s = dot(p.v, v);
        if (s >= bs) [bs, best] = [s, p];
      }
      if (best) out.push({ turnId: turn.id, noteId: best.nid, noteTitle: best.title, day: md(best.day), kind: await kindName(db, best.kind, best.label), text: best.text });
    }
    res.json(out);
  });
  app.delete("/api/convs/:id", async (req, res) => void res.json({ deleted: await deleteConvs(db, [num(req.params.id)]) }));
  app.delete("/api/themes/:id/convs", async (req, res) => {
    const ids = ((await db.prepare("SELECT id FROM convs WHERE theme_id = ? AND merged_into IS NULL").all(num(req.params.id))) as { id: number }[]).map((r) => r.id);
    res.json({ deleted: await deleteConvs(db, ids) });
  });
  app.post("/api/data/delete-convs", async (req, res) => {
    // 確認の言葉は、その人の言語で（日本語は「すべて」、英語は All。大文字と小文字は区別しない）
    if (String(req.body?.confirm ?? "").trim().toLowerCase() !== t("すべて").toLowerCase()) throw new UserError(t("確認の言葉が違います。"));
    const ids = ((await db.prepare("SELECT id FROM convs WHERE merged_into IS NULL").all()) as { id: number }[]).map((r) => r.id);
    res.json({ deleted: await deleteConvs(db, ids) });
  });
  app.get("/api/export", async (_req, res) => {
    const convs = [];
    for (const c of (await db.prepare("SELECT id, source, ai, title, summary, theme_id, day, hidden, merged_into, parent FROM convs ORDER BY id").all()) as { id: number }[])
      convs.push({
        ...c,
        turns: (await readTurns(db, c.id)).filter((t) => t.convId === c.id).map((t) => ({ role: t.role, text: t.text, hide: t.hide })),
      });
    const notes = [];
    for (const n of (await db.prepare("SELECT id FROM notes ORDER BY id").all()) as { id: number }[]) notes.push(await getNote(db, n.id));
    const all = (sql: string) => db.prepare(sql).all();
    res.setHeader("Content-Disposition", `attachment; filename="wakeline-${day()}.json"`);
    res.json({
      exportedAt: new Date().toISOString(),
      themes: await all("SELECT id, name FROM themes"),
      convs,
      notes,
      noteRelations: await all("SELECT a, b, kind FROM note_rels"),
      clues: await all("SELECT conv_id, note_id, kind FROM clues"),
      templates: await all("SELECT name, body FROM templates"),
      customParts: await all("SELECT name, swatch, shape FROM custom_kinds"),
      explanations: await all("SELECT question, cause, said, why, form, paras, made_day, wrong FROM explains"),
      reactions: await all("SELECT * FROM reactions"),
      usage: await all("SELECT name, data, at FROM events"),
      feedback: await all("SELECT text, screen, at FROM feedback"),
    });
  });

  /* ───────── ノート ───────── */
  app.get("/api/notes", async (req, res) => void res.json(await listNotes(db, String(req.query.q ?? ""))));
  // まだ保存していない下書き（:id より先に置く）
  app.get("/api/notes/drafts", async (_req, res) => void res.json(await listNotes(db, "", true)));
  app.post("/api/notes", async (req, res) => {
    const id = await createNote(db, day(), { template: String(req.body?.template ?? ""), sideConv: req.body?.sideConv ? num(req.body.sideConv) : null });
    res.json({ id });
  });
  app.get("/api/notes/:id", async (req, res) => {
    const n = await getNote(db, num(req.params.id));
    if (!n) throw new UserError(t("ノートが見つかりません。"));
    // グループのために書いているノートは、保存すると出る先のプロジェクトの名前も返す
    const to = n.teamFor ? myProjects().find((p) => p.id === group.projectOfTeamFor(n.teamFor!)) : undefined;
    res.json(to ? { ...n, teamTo: to.name } : n);
  });
  app.put("/api/notes/:id", async (req, res) => {
    const b = req.body as NoteIn;
    await updateNote(db, num(req.params.id), {
      title: String(b?.title ?? ""),
      template: String(b?.template ?? ""),
      sideConv: b?.sideConv ? num(b.sideConv) : null,
      parts: (Array.isArray(b?.parts) ? b.parts : []).map((p) => ({
        key: String(p.key),
        kind: String(p.kind),
        label: String(p.label ?? ""),
        text: String(p.text ?? ""),
        x: Number(p.x) || 0,
        y: Number(p.y) || 0,
        w: Number(p.w) || 280,
        h: Math.max(0, Number(p.h) || 0),
        fromConv: p.fromConv ? Number(p.fromConv) : null,
        bp: p.bp,
      })),
      links: (Array.isArray(b?.links) ? b.links : []).map((l: unknown) => cleanLink(l, String)).filter((l): l is Link => !!l),
    });
    res.json({ ok: true });
  });
  app.get("/api/quiz", async (_req, res) => void res.json(await listQuiz(ctx())));
  app.post("/api/quiz", async (req, res) =>
    void res.json(req.body?.conv !== undefined ? await startConvQuiz(ctx(), num(req.body.conv)) : await startQuiz(ctx(), num(req.body?.theme))),
  );
  app.get("/api/quiz/:id", async (req, res) => void res.json(await getQuiz(ctx(), num(req.params.id))));
  app.post("/api/quiz/items/:id/answer", async (req, res) => void res.json(await answerItem(ctx(), num(req.params.id), String(req.body?.answer ?? ""))));
  app.post("/api/quiz/items/:id/note", async (req, res) => void res.json(await noteFromItem(ctx(), num(req.params.id))));
  app.post("/api/notes/:id/save", async (req, res) => {
    const id = num(req.params.id);
    const r = await saveNote(ctx(), id);
    // チームのために書いたノートは、書き始めたときのプロジェクトに出す
    const tf = (await getNote(db, id))?.teamFor;
    const tp = tf ? group.projectOfTeamFor(tf) : 0;
    const team = tp && myProjects().some((p) => p.id === tp) ? await group.shareTeamNote(gctx(tp), id) : null;
    if (team?.shared) await act?.mark(me(), "share");
    res.json({ ...r, team });
  });
  // ノートの画面を離れたとき：「書いて出す」などで作ったまま何も書いていなければ消す
  app.post("/api/notes/:id/leave", async (req, res) => void res.json({ dropped: await group.dropEmptyDraft(db, num(req.params.id)) }));
  app.delete("/api/notes/:id", async (req, res) => {
    await deleteNote(db, num(req.params.id));
    res.json({ ok: true });
  });
  app.get("/api/templates", async (_req, res) => void res.json(await listTemplates(db)));
  app.post("/api/templates", async (req, res) => void res.json(await saveTemplate(db, String(req.body?.name ?? ""), req.body?.items ?? [], req.body?.links ?? [])));
  app.get("/api/kinds", async (_req, res) => void res.json(await listKinds(db)));
  app.post("/api/kinds", async (req, res) => void res.json(await addKind(db, String(req.body?.name ?? ""), String(req.body?.swatch ?? ""), String(req.body?.shape ?? ""))));
  app.put("/api/templates/:id", async (req, res) =>
    void res.json(await updateTemplate(db, String(req.params.id), String(req.body?.name ?? ""), req.body?.items ?? undefined, req.body?.links ?? undefined)),
  );
  app.delete("/api/templates/:id", async (req, res) => void res.json(await deleteTemplate(db, String(req.params.id))));
  app.post("/api/templates/restore", async (req, res) => void res.json(await restoreTemplate(db, req.body)));
  app.put("/api/kinds/:id", async (req, res) => void res.json(await updateKind(db, num(req.params.id), String(req.body?.name ?? ""), String(req.body?.swatch ?? ""), String(req.body?.shape ?? ""))));
  app.delete("/api/kinds/:id", async (req, res) => void res.json(await deleteKind(db, num(req.params.id))));
  app.post("/api/kinds/restore", async (req, res) => void res.json(await restoreKind(db, req.body)));

  /* ───────── 分析 ───────── */
  app.get("/api/themes", async (_req, res) => void res.json(await themeList(db)));
  app.get("/api/themes/:id/brief", async (req, res) => {
    const b = await themeBrief(db, num(req.params.id));
    if (!b) throw new UserError(t("テーマが見つかりません。"));
    res.json(b);
  });

  /* ───────── 使われ方・ご意見 ───────── */
  app.post("/api/events", async (req, res) => {
    await logEvent(db, String(req.body?.name ?? ""), String(req.body?.data ?? ""));
    res.json({ ok: true });
  });
  app.post("/api/feedback", async (req, res) => {
    const text = String(req.body?.text ?? "").trim();
    if (!text) throw new UserError(t("ご意見を書いてください。"));
    await saveFeedback(db, text, String(req.body?.screen ?? ""));
    res.json({ ok: true });
  });

  /* ───────── グループ ───────── */
  const kindOf = (v: unknown) => {
    if (v !== "conv" && v !== "note") throw new UserError(t("出せるのは、聞いたこととノートです。"));
    return v;
  };
  app.get("/api/group/me", async (_req, res) => void res.json(group.members(me())));
  app.get("/api/projects", async (_req, res) => void res.json({ current: als.getStore()?.project ?? 0, projects: myProjects(), auth: authOn }));
  // 作った人は、そのプロジェクトのメンバー
  app.post("/api/projects", async (req, res) => {
    const r = await group.createProject(pdb, req.body?.name);
    if (authOn) await auth.addMember(pdb, r.id, userNow().id);
    res.json(r);
  });
  // 出す先は、選んだプロジェクト（なければ今のプロジェクト）
  app.get("/api/group/preview", async (req, res) =>
    void res.json(await group.previewShare(gctx(req.query.to ? projectOf(req.query.to) : undefined), kindOf(req.query.kind), num(req.query.id))),
  );
  app.post("/api/group/share", async (req, res) => {
    const r = await group.share(gctx(req.body?.to ? projectOf(req.body.to) : undefined), kindOf(req.body?.kind), num(req.body?.id), {
      memo: String(req.body?.memo ?? ""),
      unsure: req.body?.unsure === true,
    });
    await act?.mark(me(), "share");
    // 画面に「もう誰かが聞いています」が出る
    if (r.near.length) await act?.mark(me(), "asked");
    res.json(r);
  });
  app.get("/api/group/shelf", async (_req, res) => void res.json(await group.shelf(gctx())));
  app.get("/api/group/items/:id", async (req, res) => void res.json(await group.itemDetail(gctx(), num(req.params.id))));
  app.post("/api/group/items/:id/take", async (req, res) => void res.json(await group.take(gctx(), num(req.params.id), req.body?.on !== false)));
  app.post("/api/group/items/:id/write", async (req, res) => void res.json(await group.writeFor(gctx(), num(req.params.id))));
  // 補足・反対・質問：出したものから選んでつなぐ・新しく書く・外す
  app.get("/api/group/items/:id/candidates", async (req, res) => void res.json(await group.relCandidates(gctx(), num(req.params.id))));
  app.post("/api/group/items/:id/rel", async (req, res) => void res.json(await group.relate(gctx(), num(req.body?.from), num(req.params.id), req.body?.kind)));
  app.post("/api/group/write", async (_req, res) => void res.json(await group.writeNew(gctx())));
  app.post("/api/group/items/:id/rel/write", async (req, res) => void res.json(await group.writeRel(gctx(), num(req.params.id), req.body?.kind)));
  app.delete("/api/group/rels/:id", async (req, res) => void res.json(await group.unrelate(gctx(), num(req.params.id))));
  // 個人とつなぐ：どのプロジェクトのものも合わせる
  const allProjects = async <T>(f: (c: group.GCtx, name: string) => Promise<T[]>) => (await Promise.all(myProjects().map((p) => f(gctx(p.id), p.name)))).flat();
  app.get("/api/me/shares", async (_req, res) => void res.json(await allProjects(group.myShares)));
  app.get("/api/me/forme", async (_req, res) =>
    void res.json(
      (await allProjects(group.forMe))
        .sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : 0))
        .slice(0, 30),
    ),
  );

  app.get("/api/group/map", async (_req, res) => void res.json(await group.teamMap(gctx())));

  app.use("/api", async (_req, res) => void res.status(404).json({ error: t("見つかりません。") }));
  app.get("/{*rest}", async (_req, res) => void res.sendFile(path.join(ROOT, "public", "index.html")));

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    // 利用の上限に達した：どの上限かも返す
    if (err instanceof LimitError) {
      res.status(429).json({ error: err.message, limit: err.scope });
      return;
    }
    if (err instanceof UserError || err instanceof LlmError) {
      res.status(err instanceof LlmError ? 502 : 400).json({ error: err.message });
      return;
    }
    // ファイルが読めなかったとき・送られた JSON が読めなかったときは、その説明を返す
    if (err instanceof ParseError || (err as { type?: string } | null)?.type === "entity.parse.failed") {
      res.status(400).json({ error: (err as Error).message });
      return;
    }
    console.error(err);
    res.status(500).json({ error: t("うまくいきませんでした。もう一度お試しください。") });
  });

  return app;
}

/* ───────── Vercel で動かすとき ───────── */

/**
 * Vercel は、この既定の書き出し（Express）を呼ぶ。準備（データベース・鍵）は最初のリクエストで一度だけ行う。
 * 環境変数：DATABASE_URL（Supabase の Postgres）・WAKELINE_DATA_KEY（本文の暗号化の鍵）・ANTHROPIC_API_KEY
 * パスワードを決め直すメールと、登録したアドレスを確かめるメールを送るなら、RESEND_API_KEY と MAIL_FROM も（なければ送らず、確かめもしない）
 */
let booted: Promise<express.Express> | null = null;
async function boot(): Promise<express.Express> {
  if (!config.databaseUrl) throw new Error(t("DATABASE_URL が設定されていません。"));
  if (!process.env.WAKELINE_DATA_KEY?.trim()) throw new Error(t("WAKELINE_DATA_KEY が設定されていません。"));
  ensureDataKey();
  await prepareEmbedder();
  const authOn = process.env.AUTH !== "off";
  // 利用の上限は、ログインして使うときだけ
  return createApp({
    backend: await backendFrom(config.databaseUrl, config.pgDir),
    llm: createLlm(),
    auth: authOn,
    mailer: mailerFromEnv(),
    verify: true,
    limits: authOn ? limitsFromEnv() : null,
    signups: authOn ? signupLimitsFromEnv() : null,
    samples: authOn,
  });
}
const vercel = express();
vercel.disable("x-powered-by");
vercel.use((req, res, next) => {
  (booted ??= boot().catch((err: unknown) => {
    booted = null;
    throw err;
  })).then(
    (app) => app(req, res, next),
    (err: unknown) => {
      console.error(err);
      res.status(500).json({ error: t("サーバーの準備ができていません。しばらくしてからお試しください。") });
    },
  );
});
export default vercel;

/* ───────── 直接起動したとき（npm start） ───────── */
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const major = Number(process.versions.node.split(".")[0]);
  if (major < 22) {
    console.error(t("Node.js 22 以上が必要です（今は {0}）。README の「Node.js を用意する」を見てください。", process.version));
    process.exit(1);
  }
  console.log(t("Wakeline を起動しています…"));
  ensureDataKey();
  const backend = await backendFrom(config.databaseUrl, config.pgDir);
  await prepareEmbedder();
  // 埋め込みのモデルを変えていたら、作り直す
  const authOn = process.env.AUTH !== "off";
  const members = authOn ? await auth.allMembers(coreDb(backend)) : group.MEMBERS.map((m) => m.id);
  for (const m of members) await syncEmbeddings(personalDb(backend, m), m === members[0] ? undefined : () => {});
  const llm = createLlm();
  // ログインして使う。AUTH=off なら、ログインせずに1人で使う（前と同じ）
  const mailer = mailerFromEnv();
  // 利用の上限は、ログインして使うときだけ（1人で使う AUTH=off では数えない）
  const limits = authOn ? limitsFromEnv() : null;
  // 登録の上限も、ログインして使うときだけ
  const signups = authOn ? signupLimitsFromEnv() : null;
  const app = await createApp({ backend, llm, auth: authOn, mailer, verify: true, limits, signups, samples: authOn });
  const host = process.env.HOST || "127.0.0.1";
  app.listen(config.port, host, (err?: NodeJS.ErrnoException) => {
    if (err) {
      console.error(
        err.code === "EADDRINUSE"
          ? t("ポート {0} はほかのプログラムが使っています。別のポートで起動してください（例：PORT=3100 npm start）。", config.port)
          : t("サーバーを起動できませんでした: {0}", err.message),
      );
      process.exit(1);
    }
    console.log(`Wakeline: http://localhost:${config.port}`);
    console.log(`  AI: ${llm.mode === "mock" ? t("mock（API を呼びません）") : config.model}`);
    console.log(t("  埋め込み: {0}", embedder().name));
    if (authOn)
      console.log(
        mailer
          ? t("  メール: 送れます（パスワードを決め直すリンク・登録したアドレスの確かめ）")
          : t("  メール: 設定なし（登録したアドレスは確かめません。パスワードを忘れた人には、npm run reset-link でリンクを出します）"),
      );
    if (limits) console.log(limitsLine(limits));
    if (signups) console.log(signupLine(signups));
  });
}
