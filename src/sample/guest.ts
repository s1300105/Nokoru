/**
 * ログインせずに見るお試し（はじめのページの「サンプルを見る」）。
 *
 * - 見本のデータ（seed.ts）を、言語ごとにメモリの中の PGlite に作る（最初に見られたときに一度だけ。本番のデータベースには触らない）
 * - 画面が x-sample（ja か en）を送ってきた /api/ のリクエストだけを、見本の Wakeline（ログインなし・A さん）に回す
 * - 見るだけ：GET だけ通す。GET の中の書き込み（見た印など）も、終わったら取り消す
 * - 変える操作（POST など）は「登録すると使えます」と断る。使われ方の記録と言語の切り替えは、何もせずに受ける
 * - AI は呼ばない（呼ぶところは、AI を使えないときの動きになる）
 */
import type { Express, NextFunction, Request, RequestHandler, Response } from "express";
import { isLang, t, type Lang } from "../i18n.js";
import { withLang } from "../lang.js";
import { createLlm, LlmError, type Llm } from "../llm/index.js";
import { pgliteBackend, rolledBack, type Backend } from "../sql.js";
import { seedSample } from "./seed.js";

/** AI を呼ばない窓口。呼ぶと、AI を使えないときの動きになる */
const NO_AI: Llm = {
  mode: "mock",
  modelFor: () => "none",
  run: async () => {
    throw new LlmError(t("お試しでは AI を使いません。登録すると使えます。"));
  },
};

/** 見本の Wakeline を作る関数（server.ts の createApp。行き来の import を避けるために受け取る） */
type Make = (deps: { backend: Backend; llm: Llm; auth: false; today: () => string; guest: true }) => Promise<Express>;

/** 変えずに受けるもの（記録と言語の切り替え） */
const QUIET = new Set(["/api/events", "/api/lang"]);

export function sampleEntrance(make: Make, today: () => string): RequestHandler {
  const made = new Map<Lang, Promise<{ backend: Backend; app: Express }>>();
  const get = (lang: Lang) => {
    let p = made.get(lang);
    if (!p) {
      p = (async () => {
        const backend = await pgliteBackend();
        const day0 = today();
        await seedSample(backend, { lang, day0, llm: createLlm("mock") });
        return { backend, app: await make({ backend, llm: NO_AI, auth: false, today: () => day0, guest: true }) };
      })();
      made.set(lang, p);
      p.catch(() => made.delete(lang));
    }
    return p;
  };
  return (req: Request, res: Response, next: NextFunction) => {
    const want = req.get("x-sample");
    if (!want || !req.path.startsWith("/api/")) return next();
    const lang: Lang = isLang(want) ? want : "en";
    if (req.method !== "GET") {
      if (QUIET.has(req.path)) return void res.json({ ok: true });
      return void res.status(403).json({ error: withLang(lang, () => t("お試しでは、見るだけです。登録すると、自分のデータで使えます。")) });
    }
    get(lang)
      .then(({ backend, app }) =>
        rolledBack(
          backend,
          () =>
            new Promise<void>((done) => {
              res.on("finish", done);
              res.on("close", done);
              app(req, res, (err?: unknown) => {
                if (err) next(err);
                done();
              });
            }),
        ),
      )
      .catch(next);
  };
}
