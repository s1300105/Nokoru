import { createHash } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { checkPassword, hashPassword, readCookie, resetByHand } from "../src/auth.js";
import { coreDb } from "../src/db.js";
import * as group from "../src/group.js";
import { mailerFromEnv, resendMailer, type Mail } from "../src/mail.js";
import { createApp } from "../src/server.js";
import { setup } from "./helpers.js";

let server: Server;
let base = "";
let ctx: Awaited<ReturnType<typeof setup>>;
/** 送ったことにしたメール（試験では、実際には送らない） */
const sent: Mail[] = [];
let mailDown = false;

/** ブラウザ1つ分（クッキーを覚える） */
function browser() {
  let cookie = "";
  const call = async <T = any>(method: string, url: string, body?: unknown, h: Record<string, string> = {}): Promise<{ status: number; json: T; setCookie: string }> => {
    const r = await fetch(base + url, {
      method,
      headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...(cookie ? { cookie } : {}), ...h },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const sc = r.headers.get("set-cookie") ?? "";
    if (sc) cookie = sc.split(";")[0]!.endsWith("=") ? "" : sc.split(";")[0]!;
    return { status: r.status, json: (await r.json()) as T, setCookie: sc };
  };
  return { call, cookie: () => cookie };
}

beforeAll(async () => {
  ctx = await setup();
  const mailer = async (m: Mail) => {
    if (mailDown) throw new Error("503 application_error");
    sent.push(m);
  };
  const app = await createApp({ backend: ctx.backend, llm: ctx.llm, today: () => ctx.today, auth: true, mailer });
  await new Promise<void>((ok) => {
    server = app.listen(0, "127.0.0.1", () => ok());
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 60_000);
/** 最初の人（田中）と、その最初のプロジェクト */
async function first() {
  const a = browser();
  await a.call("POST", "/api/auth/login", { email: "t@example.com", password: "password-1" });
  const pid = (await a.call("GET", "/api/projects")).json.projects[0].id as number;
  return { pid, a };
}

afterAll(() => {
  server?.close();
  void ctx?.backend.close();
});

describe("ログイン", () => {
  it("パスワードはハッシュで置き、同じものだけ通る", async () => {
    const h = await hashPassword("correct horse");
    expect(h).toMatch(/^scrypt\$131072\$8\$1\$/);
    expect(h).not.toContain("correct");
    expect(await checkPassword("correct horse", h)).toBe(true);
    expect(await checkPassword("correct hors", h)).toBe(false);
    expect(readCookie("a=1; wl_session=x%2By; b=2", "wl_session")).toBe("x+y");
  });

  it("ログインしていなければ 401。登録・ログイン・ログアウト", async () => {
    const b = browser();
    expect((await b.call("GET", "/api/state")).status).toBe(401);
    expect((await b.call("GET", "/api/auth/me")).json).toMatchObject({ auth: true, user: null });
    // 短いパスワード・おかしなメールは断る
    expect((await b.call("POST", "/api/auth/register", { name: "田中", email: "t@example.com", password: "short" })).json.error).toMatch(/8文字/);
    expect((await b.call("POST", "/api/auth/register", { name: "田中", email: "nope", password: "password-1" })).status).toBe(400);

    const r = await b.call("POST", "/api/auth/register", { name: "田中さん", email: "T@Example.com", password: "password-1" });
    expect(r.status).toBe(200);
    // 最初の人は、前からのデータ（A さん）を引き継ぐ
    expect(r.json.member).toBe("a");
    expect(r.setCookie).toMatch(/wl_session=.+HttpOnly/i);
    expect(r.setCookie).toMatch(/SameSite=Lax/i);
    expect((await b.call("GET", "/api/auth/me")).json).toMatchObject({ user: { name: "田中", email: "t@example.com" }, member: "a", projects: 1 });
    expect((await b.call("GET", "/api/state")).status).toBe(200);
    // 同じメールは2回登録できない
    expect((await browser().call("POST", "/api/auth/register", { name: "x", email: "t@example.com", password: "password-2" })).json.error).toMatch(/登録されています/);

    await b.call("POST", "/api/auth/logout");
    expect((await b.call("GET", "/api/state")).status).toBe(401);
    expect((await b.call("POST", "/api/auth/login", { email: "t@example.com", password: "wrong-pass" })).json.error).toMatch(/違います/);
    expect((await b.call("POST", "/api/auth/login", { email: "t@example.com", password: "password-1" })).status).toBe(200);
    expect((await b.call("GET", "/api/state")).status).toBe(200);
  });

  it("間違いが続くと、しばらく受け付けない", async () => {
    const b = browser();
    // 2人目からも、招待リンクなしで登録できる
    const r = await b.call("POST", "/api/auth/register", { name: "鈴木", email: "s@example.com", password: "password-s" });
    expect(r.status).toBe(200);
    expect(r.json.member).toMatch(/^u\d+$/);
    for (let i = 0; i < 5; i++) await b.call("POST", "/api/auth/login", { email: "s@example.com", password: "nope-nope" });
    expect((await b.call("POST", "/api/auth/login", { email: "s@example.com", password: "password-s" })).json.error).toMatch(/10分/);
  });

  it("招待リンクで入ったプロジェクトだけ見える。個人のデータは人ごと", async () => {
    const { pid, a } = await first();
    const b = browser();
    // 登録しただけでは、どのプロジェクトにも入らない（招待リンクの「入る」で入る）
    const rb = await b.call("POST", "/api/auth/register", { name: "佐藤", email: "sato@example.com", password: "password-b" });
    expect(rb.json.member).toMatch(/^u\d+$/);
    expect((await b.call("GET", "/api/projects")).json).toMatchObject({ projects: [], current: 0 });
    expect((await b.call("GET", "/api/group/shelf")).json.error).toMatch(/プロジェクト/);
    // 入っていないプロジェクトの招待リンクは作れない
    expect((await b.call("GET", `/api/projects/${pid}/invite`)).json.error).toMatch(/入っていません/);

    // 個人のデータは分かれている
    await a.call("POST", "/api/convs/paste", { text: "あなた：円高で株価は？\nAI：下がることが多いです。" });
    expect((await a.call("GET", "/api/state")).json.convs).toBe(1);
    expect((await b.call("GET", "/api/state")).json.convs).toBe(0);

    // 招待リンク → 入る
    const inv = await a.call("GET", `/api/projects/${pid}/invite`);
    expect(inv.json.members).toEqual(["田中"]);
    expect((await b.call("GET", `/api/invites/${inv.json.token}`)).json).toMatchObject({ id: pid, joined: false });
    expect((await b.call("POST", `/api/invites/${inv.json.token}`)).json).toEqual({ id: pid });
    expect((await b.call("GET", "/api/projects")).json.projects.map((p: { id: number }) => p.id)).toEqual([pid]);

    // 出したものに、登録した名前が出る
    const convId = (await a.call("GET", "/api/convs")).json.convs[0]?.id;
    expect(convId).toBeTruthy();
    await a.call("POST", "/api/group/share", { kind: "conv", id: convId }, { "x-project": String(pid) });
    const shelf = (await b.call("GET", "/api/group/shelf", undefined, { "x-project": String(pid) })).json as { items: { by: string }[] }[];
    expect(shelf.flatMap((c) => c.items).map((i) => i.by)).toEqual(["田中さん"]);

    // B さんの作ったプロジェクトは、A さんには見えない（作った人はメンバー）
    const { id: p2 } = (await b.call("POST", "/api/projects", { name: "Bの" })).json;
    expect((await a.call("GET", "/api/projects")).json.projects.map((p: { id: number }) => p.id)).toEqual([pid]);
    expect((await a.call("GET", "/api/group/shelf", undefined, { "x-project": String(p2) })).json).not.toEqual([]);

    // 作り直すと、前のリンクは使えない
    const again = await a.call("POST", `/api/projects/${pid}/invite`);
    expect(again.json.token).not.toBe(inv.json.token);
    expect((await b.call("GET", `/api/invites/${inv.json.token}`)).json.error).toMatch(/使えません/);
  });

  it("拡張は鍵で会話を送れる（ほかの操作には使えない）", async () => {
    const b = browser();
    await b.call("POST", "/api/auth/login", { email: "sato@example.com", password: "password-b" });
    const { key } = (await b.call("POST", "/api/ext-key")).json as { key: string };
    expect(key).toMatch(/^wl_/);
    expect((await b.call("GET", "/api/auth/me")).json.extKey).toBe(true);
    const ext = browser();
    const auth = { authorization: `Bearer ${key}` };
    const sent = await ext.call("POST", "/api/convs/capture", { turns: [{ role: "user", text: "鍵で送る" }, { role: "ai", text: "届きました" }], url: "https://chat.example/c/1", ai: "ChatGPT" }, auth);
    expect(sent.json.status).toBe("saved");
    expect((await b.call("GET", "/api/state")).json.convs).toBe(1);
    expect((await ext.call("GET", "/api/state", undefined, auth)).status).toBe(401);
    expect((await ext.call("POST", "/api/convs/capture", { text: "x" }, { authorization: "Bearer wl_nope" })).json.error).toMatch(/鍵/);
    // 作り直すと、前の鍵は使えない
    await b.call("POST", "/api/ext-key");
    expect((await ext.call("POST", "/api/convs/capture", { text: "x" }, auth)).status).toBe(401);
  });
});

describe("パスワードを決め直す", () => {
  const sha = (v: string) => createHash("sha256").update(v).digest("hex");
  /** メールの中のリンクの印 */
  const tokenIn = (m: Mail) => /#\/reset\/([\w-]{40,})/.exec(m.text)![1]!;
  const MORI = "mori@example.com";

  beforeAll(() => {
    process.env.APP_URL = "https://wakeline.example/";
  });
  afterAll(() => {
    delete process.env.APP_URL;
  });

  it("メールで届くリンクで、新しいパスワードにできる。リンクは1回だけ使え、ログインはすべて切れる", async () => {
    const b = browser();
    await b.call("POST", "/api/auth/register", { name: "森", email: MORI, password: "password-old" });
    expect((await b.call("GET", "/api/auth/me")).json.mail).toBe(true);
    // 別の端末でもログインしている
    const other = browser();
    await other.call("POST", "/api/auth/login", { email: MORI, password: "password-old" });

    // 登録されていないアドレスでも、同じ返事をする（メールは送らない）。アドレスの形がおかしいときだけ断る
    const anon = browser();
    expect((await anon.call("POST", "/api/auth/forgot", { email: "nobody@example.com" })).json).toEqual({ ok: true });
    expect(sent).toHaveLength(0);
    expect((await anon.call("POST", "/api/auth/forgot", { email: "nope" })).status).toBe(400);

    expect((await anon.call("POST", "/api/auth/forgot", { email: " Mori@Example.com " })).json).toEqual({ ok: true });
    expect(sent).toHaveLength(1);
    const m = sent[0]!;
    expect(m.to).toBe(MORI);
    expect(m.subject).toBe("Wakeline のパスワードの再設定");
    // リンクの頭は、設定した URL（送られてきた Host からは作らない）
    expect(m.text).toMatch(/\nhttps:\/\/wakeline\.example\/#\/reset\/[\w-]{43}\n/);
    expect(m.html).toContain('<a href="https://wakeline.example/#/reset/');
    const token = tokenIn(m);
    // データには、リンクの印そのものではなくハッシュだけを置く
    const rows = await coreDb(ctx.backend).prepare("SELECT token_hash FROM resets").all<{ token_hash: string }>();
    expect(rows.map((r) => r.token_hash)).toEqual([sha(token)]);

    expect((await anon.call("POST", "/api/auth/reset/check", { token })).json).toEqual({ email: MORI });
    expect((await anon.call("POST", "/api/auth/reset/check", { token: `${token}x` })).json.error).toMatch(/使えません/);
    expect((await anon.call("POST", "/api/auth/reset/check", {})).json.error).toMatch(/使えません/);
    // 短いパスワードは断る（リンクは、まだ使える）
    expect((await anon.call("POST", "/api/auth/reset", { token, password: "short" })).json.error).toMatch(/8文字/);
    const done = await anon.call("POST", "/api/auth/reset", { token, password: "password-new" });
    expect(done.json).toEqual({ ok: true });
    // ログインはさせない（新しいパスワードで、ふつうにログインしてもらう）
    expect(done.setCookie).toBe("");
    expect((await anon.call("GET", "/api/state")).status).toBe(401);
    // ログインしていた端末は、すべて切れる
    expect((await b.call("GET", "/api/state")).status).toBe(401);
    expect((await other.call("GET", "/api/state")).status).toBe(401);
    expect((await b.call("POST", "/api/auth/login", { email: MORI, password: "password-old" })).json.error).toMatch(/違います/);
    expect((await b.call("POST", "/api/auth/login", { email: MORI, password: "password-new" })).status).toBe(200);
    // 同じリンクは、2回は使えない
    expect((await anon.call("POST", "/api/auth/reset", { token, password: "password-3rd" })).json.error).toMatch(/使えません/);
    expect((await anon.call("POST", "/api/auth/reset/check", { token })).json.error).toMatch(/使えません/);
    expect((await b.call("GET", "/api/state")).status).toBe(200);
  });

  it("メールは画面の言語で書く。同じ人には1時間に3通まで。決め直すと、ほかのリンクも使えなくなる", async () => {
    sent.length = 0;
    const anon = browser();
    await anon.call("POST", "/api/auth/forgot", { email: MORI }, { "x-lang": "en" });
    expect(sent[0]!.subject).toBe("Reset your Wakeline password");
    expect(sent[0]!.text).toContain("The link works for 1 hour and can be used once.");
    // 同時にいくつ送られても、3通まで（返事はどれも同じ）
    const more = await Promise.all([1, 2, 3, 4, 5].map(() => anon.call("POST", "/api/auth/forgot", { email: MORI })));
    expect(more.map((r) => r.json)).toEqual(more.map(() => ({ ok: true })));
    expect(sent).toHaveLength(3);
    expect(sent[1]!.subject).toBe("Wakeline のパスワードの再設定");

    // 同じリンクで同時に2回送られても、通るのは1回だけ
    const [t1, t2] = [tokenIn(sent[0]!), tokenIn(sent[1]!)];
    const both = await Promise.all(["password-aaa", "password-bbb"].map((password) => browser().call("POST", "/api/auth/reset", { token: t2, password })));
    expect(both.map((r) => r.status).sort()).toEqual([200, 400]);
    const won = both[0]!.status === 200 ? "password-aaa" : "password-bbb";
    expect((await browser().call("POST", "/api/auth/login", { email: MORI, password: won })).status).toBe(200);
    // 残っていたほかのリンクも使えない
    expect((await anon.call("POST", "/api/auth/reset/check", { token: t1 })).json.error).toMatch(/使えません/);
    // 決め直したあとは、また送れる
    await anon.call("POST", "/api/auth/forgot", { email: MORI });
    expect(sent).toHaveLength(4);
  });

  it("メールを送れなかったときも、返事は変えない", async () => {
    sent.length = 0;
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    mailDown = true;
    try {
      const r = await browser().call("POST", "/api/auth/forgot", { email: MORI });
      expect(r.status).toBe(200);
      expect(r.json).toEqual({ ok: true });
      expect(sent).toHaveLength(0);
      expect(log.mock.calls.map((c) => String(c[0]))).toEqual(["[mail] 503 application_error"]);
    } finally {
      mailDown = false;
      log.mockRestore();
    }
  });

  it("期限が切れたリンクは使えない。運営者が手渡すリンクは24時間。間違いが続いて止まっていても、決め直せばログインできる", async () => {
    const pdb = coreDb(ctx.backend);
    const b = browser();
    for (let i = 0; i < 5; i++) await b.call("POST", "/api/auth/login", { email: MORI, password: "nope-nope" });
    expect((await b.call("POST", "/api/auth/login", { email: MORI, password: "nope-nope" })).json.error).toMatch(/10分/);

    expect(await resetByHand(pdb, "nobody@example.com")).toBeNull();
    const old = (await resetByHand(pdb, MORI))!;
    const row = (await pdb.prepare("SELECT expires FROM resets WHERE token_hash = ?").get<{ expires: string }>(sha(old)))!;
    const hours = (Date.parse(row.expires) - Date.now()) / 3_600_000;
    expect(hours).toBeGreaterThan(23.9);
    expect(hours).toBeLessThanOrEqual(24);
    // 期限を過ぎたことにする
    await pdb.prepare("UPDATE resets SET expires = ? WHERE token_hash = ?").run(new Date(Date.now() - 1000).toISOString(), sha(old));
    expect((await b.call("POST", "/api/auth/reset/check", { token: old })).json.error).toMatch(/使えません/);
    expect((await b.call("POST", "/api/auth/reset", { token: old, password: "password-5th" })).json.error).toMatch(/使えません/);

    const token = (await resetByHand(pdb, " Mori@example.com"))!;
    expect((await b.call("POST", "/api/auth/reset", { token, password: "password-5th" })).status).toBe(200);
    expect((await b.call("POST", "/api/auth/login", { email: MORI, password: "password-5th" })).status).toBe(200);
  });

  it("メールの設定がなければ、送らずに、運営者に頼むよう返す", async () => {
    const app = await createApp({ backend: ctx.backend, llm: ctx.llm, today: () => ctx.today, auth: true });
    const s = await new Promise<Server>((ok) => {
      const x = app.listen(0, "127.0.0.1", () => ok(x));
    });
    try {
      const u = `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
      expect(((await (await fetch(`${u}/api/auth/me`)).json()) as { mail: boolean }).mail).toBe(false);
      const r = await fetch(`${u}/api/auth/forgot`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: MORI }) });
      expect(r.status).toBe(400);
      expect(((await r.json()) as { error: string }).error).toMatch(/運営者/);
    } finally {
      s.close();
    }
  });

  it("メールを送る API（Resend）の呼び方", async () => {
    const from = "Wakeline <no-reply@mail.example.com>";
    expect(mailerFromEnv({})).toBeNull();
    expect(mailerFromEnv({ RESEND_API_KEY: "re_test" })).toBeNull();
    expect(mailerFromEnv({ MAIL_FROM: from })).toBeNull();
    expect(mailerFromEnv({ RESEND_API_KEY: "re_test", MAIL_FROM: from })).toBeTypeOf("function");

    const calls: { url: string; init: RequestInit }[] = [];
    let reply = () => new Response(JSON.stringify({ id: "49a3999c" }), { status: 200 });
    const fake = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      return reply();
    }) as typeof fetch;
    const send = resendMailer("re_test", from, fake);
    await send({ to: "a@example.com", subject: "件名", text: "本文", html: "<p>本文</p>" });
    expect(calls[0]!.url).toBe("https://api.resend.com/emails");
    expect(calls[0]!.init.method).toBe("POST");
    expect(calls[0]!.init.headers).toEqual({ Authorization: "Bearer re_test", "Content-Type": "application/json", "User-Agent": "wakeline" });
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ from, to: ["a@example.com"], subject: "件名", text: "本文", html: "<p>本文</p>" });
    // 断られたら、理由つきで失敗にする
    reply = () => new Response(JSON.stringify({ statusCode: 403, name: "validation_error", message: "The example.com domain is not verified." }), { status: 403 });
    await expect(send({ to: "a@example.com", subject: "s", text: "t", html: "" })).rejects.toThrow("403 validation_error The example.com domain is not verified.");
    reply = () => new Response("oops", { status: 502 });
    await expect(send({ to: "a@example.com", subject: "s", text: "t", html: "" })).rejects.toThrow("502");
  });
});
