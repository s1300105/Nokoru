import { createHash } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { coreDb } from "../src/db.js";
import type { Mail } from "../src/mail.js";
import { createApp, type AppDeps } from "../src/server.js";
import { DEFAULT_SIGNUP, ipGroup, reserveSignup, signupLimitsFromEnv } from "../src/signup.js";
import { setup } from "./helpers.js";

/**
 * A2：登録したメールアドレスを、届いたリンクで確かめる。登録の乱用（短い時間の大量登録）への上限
 */

let ctx: Awaited<ReturnType<typeof setup>>;
const servers: Server[] = [];
/** 送ったことにしたメール */
const sent: Mail[] = [];
let clock = new Date("2026-12-14T09:00:00Z");

async function start(deps: Partial<AppDeps>): Promise<string> {
  const app = await createApp({ backend: ctx.backend, llm: ctx.llm, today: () => ctx.today, auth: true, now: () => clock, ...deps });
  const server = await new Promise<Server>((ok) => {
    const s = app.listen(0, "127.0.0.1", () => ok(s));
  });
  servers.push(server);
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** ブラウザ1つ分（クッキーを覚える） */
function browser(base: string) {
  let cookie = "";
  const call = async <T = any>(method: string, url: string, body?: unknown, h: Record<string, string> = {}) => {
    const r = await fetch(base + url, {
      method,
      headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...(cookie ? { cookie } : {}), ...h },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const sc = r.headers.get("set-cookie") ?? "";
    if (sc) cookie = sc.split(";")[0]!.endsWith("=") ? "" : sc.split(";")[0]!;
    return { status: r.status, json: (await r.json()) as T, setCookie: sc };
  };
  return { call };
}

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const tokenIn = (m: Mail) => /#\/verify\/([\w-]+)/.exec(m.text)![1]!;
const verifiedOf = async (email: string) => Number(((await coreDb(ctx.backend).prepare("SELECT verified FROM users WHERE email = ?").get(email)) as { verified: number }).verified);

let withMail = "";
let noMail = "";
let limited = "";

beforeAll(async () => {
  process.env.APP_URL = "https://wakeline.example";
  ctx = await setup();
  withMail = await start({ mailer: async (m) => void sent.push(m), verify: true });
  noMail = await start({ mailer: null, verify: true });
  limited = await start({ mailer: null, signups: { ipHour: 2, ipDay: 3, all: 100 } });
}, 60_000);

afterAll(() => {
  delete process.env.APP_URL;
  for (const s of servers) s.close();
  void ctx?.backend.close();
});

describe("メールアドレスの確かめ（メールの設定があるとき）", () => {
  const ANN = "ann@example.com";

  it("登録してもログインさせず、確かめるリンクを送る。リンクを開いただけでは確かめず、「確定する」で確かめる", async () => {
    // 最初の人は前からの人（確かめ済み）にしておく
    await browser(noMail).call("POST", "/api/auth/register", { name: "田中", email: "t@example.com", password: "password-1" });
    expect(await verifiedOf("t@example.com")).toBe(1);

    const b = browser(withMail);
    const r = await b.call("POST", "/api/auth/register", { name: "Ann", email: " Ann@Example.com ", password: "password-1", join: "inv_Token-1" });
    expect(r.json).toEqual({ verify: true, email: ANN });
    expect(r.setCookie).toBe("");
    expect((await b.call("GET", "/api/state")).status).toBe(401);
    expect(await verifiedOf(ANN)).toBe(0);

    expect(sent).toHaveLength(1);
    const m = sent[0]!;
    expect(m.to).toBe(ANN);
    expect(m.subject).toBe("Wakeline のメールアドレスの確かめ");
    // 招待から登録した人は、確かめたあと招待に戻す
    expect(m.text).toMatch(/\nhttps:\/\/wakeline\.example\/#\/verify\/[\w-]{43}\?join=inv_Token-1\n/);
    const token = tokenIn(m);
    // データには、印そのものではなくハッシュだけ
    const rows = await coreDb(ctx.backend).prepare("SELECT token_hash FROM verifies").all<{ token_hash: string }>();
    expect(rows.map((x) => x.token_hash)).toEqual([sha(token)]);

    // 確かめる前にログインしようとしても、ログインさせない（パスワードが違えば、ふつうに断る）
    expect((await b.call("POST", "/api/auth/login", { email: ANN, password: "password-x" })).json.error).toMatch(/違います/);
    const early = await b.call("POST", "/api/auth/login", { email: ANN, password: "password-1" });
    expect(early.json).toEqual({ verify: true, email: ANN, again: true });
    expect(early.setCookie).toBe("");

    // リンクを開く（メールの検査が先に開いても、まだ確かめない）
    const anon = browser(withMail);
    expect((await anon.call("POST", "/api/auth/verify/check", { token })).json).toEqual({ email: ANN });
    expect(await verifiedOf(ANN)).toBe(0);
    expect((await anon.call("POST", "/api/auth/verify/check", { token: `${token}x` })).json.error).toMatch(/使えません/);

    // 「確定する」：確かめる。ログインはさせない
    const done = await anon.call("POST", "/api/auth/verify", { token });
    expect(done.json).toEqual({ email: ANN });
    expect(done.setCookie).toBe("");
    expect(await verifiedOf(ANN)).toBe(1);
    // 同じリンクは2回は使えない
    expect((await anon.call("POST", "/api/auth/verify", { token })).json.error).toMatch(/使えません/);
    expect((await anon.call("POST", "/api/auth/verify/check", { token })).json.error).toMatch(/使えません/);

    const ok = await b.call("POST", "/api/auth/login", { email: ANN, password: "password-1" });
    expect(ok.status).toBe(200);
    expect(ok.json.member).toMatch(/^u\d+$/);
    expect((await b.call("GET", "/api/state")).status).toBe(200);
  });

  it("もう一度送る：同じ人には1時間に3通まで。いない人・確かめ済みの人でも同じ返事で、メールは送らない", async () => {
    sent.length = 0;
    const b = browser(withMail);
    await b.call("POST", "/api/auth/register", { name: "Bo", email: "bo@example.com", password: "password-1" }, { "x-lang": "en" });
    // メールは画面の言語で書く
    expect(sent[0]!.subject).toBe("Confirm your email for Wakeline");
    expect(sent[0]!.text).toContain("This link works for 24 hours.");
    expect(sent[0]!.text).not.toContain("?join=");
    // 同時にいくつ送られても、登録のときの1通と合わせて3通まで
    const more = await Promise.all([1, 2, 3, 4].map(() => b.call("POST", "/api/auth/verify/send", { email: "bo@example.com", join: "../bad" })));
    expect(more.map((r) => r.json)).toEqual(more.map(() => ({ ok: true })));
    expect(sent).toHaveLength(3);
    // 招待の印の形が違えば、リンクに付けない
    expect(sent.every((m) => !m.text.includes("join="))).toBe(true);
    // 1時間たてば、また送れる（送った時刻を1時間前にずらす）
    await coreDb(ctx.backend).prepare("UPDATE verifies SET created_at = ?").run(new Date(Date.now() - 61 * 60_000).toISOString());
    await b.call("POST", "/api/auth/verify/send", { email: "bo@example.com" });
    expect(sent).toHaveLength(4);
    // 前に送ったリンクも、期限までは使える
    expect((await b.call("POST", "/api/auth/verify/check", { token: tokenIn(sent[0]!) })).json).toEqual({ email: "bo@example.com" });

    for (const email of ["nobody@example.com", ANN]) expect((await b.call("POST", "/api/auth/verify/send", { email })).json).toEqual({ ok: true });
    expect(sent).toHaveLength(4);
    expect((await b.call("POST", "/api/auth/verify/send", { email: "nope" })).status).toBe(400);
  });

  it("確かめていない人も、パスワードを決め直すと確かめたことになる（リンクがメールで届いたので）", async () => {
    sent.length = 0;
    const b = browser(withMail);
    await b.call("POST", "/api/auth/register", { name: "Cy", email: "cy@example.com", password: "password-1" });
    await b.call("POST", "/api/auth/forgot", { email: "cy@example.com" });
    const reset = /#\/reset\/([\w-]+)/.exec(sent[1]!.text)![1]!;
    expect((await b.call("POST", "/api/auth/reset", { token: reset, password: "password-2" })).json).toEqual({ ok: true });
    expect(await verifiedOf("cy@example.com")).toBe(1);
    expect((await b.call("POST", "/api/auth/login", { email: "cy@example.com", password: "password-2" })).status).toBe(200);
  });

  it("人には見えない欄が埋まっていれば、登録しない", async () => {
    sent.length = 0;
    const r = await browser(withMail).call("POST", "/api/auth/register", { name: "Bot", email: "bot@example.com", password: "password-1", website: "http://spam.example" });
    expect(r.status).toBe(400);
    expect(r.json.error).toBe("登録できませんでした。");
    expect(await coreDb(ctx.backend).prepare("SELECT 1 FROM users WHERE email = ?").get("bot@example.com")).toBeUndefined();
    expect(sent).toHaveLength(0);
  });
});

describe("メールの設定がないとき", () => {
  it("今までどおり、確かめずに登録してすぐ使える。もう一度送ることはできない", async () => {
    const b = browser(noMail);
    const r = await b.call("POST", "/api/auth/register", { name: "Dee", email: "dee@example.com", password: "password-1" });
    expect(r.status).toBe(200);
    expect(r.setCookie).toContain("wl_session=");
    expect(await verifiedOf("dee@example.com")).toBe(1);
    expect((await b.call("GET", "/api/state")).status).toBe(200);
    expect((await b.call("POST", "/api/auth/verify/send", { email: "dee@example.com" })).status).toBe(400);
  });

  it("メールの設定をあとで外しても、確かめていない人はログインできる（締め出さない）", async () => {
    const b = browser(noMail);
    await browser(withMail).call("POST", "/api/auth/register", { name: "Eve", email: "eve@example.com", password: "password-1" });
    expect(await verifiedOf("eve@example.com")).toBe(0);
    expect((await b.call("POST", "/api/auth/login", { email: "eve@example.com", password: "password-1" })).setCookie).toContain("wl_session=");
  });
});

describe("登録の上限", () => {
  it("同じ接続元からは1時間・24時間の上限まで。登録できなかったものは数えない", async () => {
    const b = browser(limited);
    const reg = (name: string) => b.call("POST", "/api/auth/register", { name, email: `${name}@limit.example`, password: "password-1" });
    expect((await reg("l1")).status).toBe(200);
    // 登録済みのアドレス・短いパスワードは、数えない
    expect((await reg("l1")).json.error).toMatch(/登録されています/);
    expect((await b.call("POST", "/api/auth/register", { name: "x", email: "x@limit.example", password: "short" })).status).toBe(400);
    expect((await reg("l2")).status).toBe(200);
    const over = await reg("l3");
    expect(over.status).toBe(400);
    expect(over.json.error).toMatch(/接続元からの登録が多すぎます/);
    expect(await coreDb(ctx.backend).prepare("SELECT 1 FROM users WHERE email = ?").get("l3@limit.example")).toBeUndefined();
    // 1時間たつと、24時間の上限（3件）まで
    clock = new Date(clock.getTime() + 61 * 60_000);
    expect((await reg("l3")).status).toBe(200);
    expect((await reg("l4")).json.error).toMatch(/接続元からの登録が多すぎます/);
    // 英語の画面には英語で
    expect((await b.call("POST", "/api/auth/register", { name: "l4", email: "l4@limit.example", password: "password-1" }, { "x-lang": "en" })).json.error).toBe(
      "Too many sign-ups from this network. Please try again later.",
    );
    // 接続元は、そのままは置かない
    const rows = await coreDb(ctx.backend).prepare("SELECT ip_hash FROM signups").all<{ ip_hash: string }>();
    expect(rows).toHaveLength(3);
    for (const r of rows) expect(r.ip_hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("全体の上限。2日たった行は消す", async () => {
    const core = coreDb(ctx.backend);
    await core.prepare("DELETE FROM signups").run();
    const lim = { ipHour: 5, ipDay: 20, all: 3 };
    const at = new Date("2026-12-20T00:00:00Z");
    for (const ip of ["198.51.100.1", "198.51.100.2", "2001:db8:1:2::1"]) await reserveSignup(core, lim, ip, at);
    // 同じ回線（IPv6 の先頭 64 ビット）は、同じ接続元として数える
    await expect(reserveSignup(core, { ...lim, all: 100, ipHour: 1 }, "2001:db8:1:2:aaaa::9", at)).rejects.toThrow(/接続元/);
    await expect(reserveSignup(core, lim, "203.0.113.9", at)).rejects.toThrow(/新しい登録を受け付けていません/);
    // 24時間たてば、また受け付ける
    const next = new Date(at.getTime() + 25 * 3_600_000);
    const release = await reserveSignup(core, lim, "203.0.113.9", next);
    await release();
    expect(Number(((await core.prepare("SELECT COUNT(*) AS n FROM signups").get()) as { n: number }).n)).toBe(3);
    await reserveSignup(core, lim, "203.0.113.9", new Date(at.getTime() + 49 * 3_600_000));
    expect(Number(((await core.prepare("SELECT COUNT(*) AS n FROM signups").get()) as { n: number }).n)).toBe(1);
  });

  it("接続元のまとめ方と、環境変数", () => {
    expect(ipGroup("::ffff:192.0.2.7")).toBe("192.0.2.7");
    expect(ipGroup("192.0.2.7")).toBe("192.0.2.7");
    expect(ipGroup("2001:0db8:0000:0001:0000:0000:0000:0001")).toBe("2001:db8:0:1::/64");
    expect(ipGroup("2001:db8::1")).toBe("2001:db8:0:0::/64");
    expect(ipGroup("2001:db8:1:2:3:4:5:6")).toBe("2001:db8:1:2::/64");
    expect(ipGroup("fe80::1%eth0")).toBe("fe80:0:0:0::/64");
    expect(ipGroup("::1")).toBe("0:0:0:0::/64");
    expect(signupLimitsFromEnv({})).toEqual(DEFAULT_SIGNUP);
    expect(signupLimitsFromEnv({ LIMIT_SIGNUP_IP_HOUR: "10", LIMIT_SIGNUP_IP_DAY: " ", LIMIT_SIGNUP_DAY: "0" })).toEqual({ ipHour: 10, ipDay: DEFAULT_SIGNUP.ipDay, all: 0 });
  });
});
