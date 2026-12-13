import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { checkPassword, hashPassword, readCookie } from "../src/auth.js";
import * as group from "../src/group.js";
import { createApp } from "../src/server.js";
import { setup } from "./helpers.js";

let server: Server;
let base = "";
let ctx: Awaited<ReturnType<typeof setup>>;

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
  const app = await createApp({ backend: ctx.backend, llm: ctx.llm, today: () => ctx.today, auth: true });
  await new Promise<void>((ok) => {
    server = app.listen(0, "127.0.0.1", () => ok());
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 60_000);
/** 最初の人（田中）が、最初のプロジェクトの招待リンクの印をもらう */
async function inviteToken() {
  const a = browser();
  await a.call("POST", "/api/auth/login", { email: "t@example.com", password: "password-1" });
  const pid = (await a.call("GET", "/api/projects")).json.projects[0].id as number;
  return { pid, a, token: (await a.call("GET", `/api/projects/${pid}/invite`)).json.token as string };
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
    // まだ誰もいないので、招待リンクなしで登録できる
    expect((await b.call("GET", "/api/auth/me")).json).toMatchObject({ auth: true, user: null, open: true });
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
    expect((await browser().call("GET", "/api/auth/me")).json.open).toBe(false);
    // 2人目からは、招待リンクからだけ
    expect((await browser().call("POST", "/api/auth/register", { name: "x", email: "x@example.com", password: "password-x" })).json.error).toMatch(/招待リンクからだけ/);
    expect((await browser().call("POST", "/api/auth/register", { name: "x", email: "x@example.com", password: "password-x", invite: "nope" })).json.error).toMatch(/使えません/);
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
    const { token } = await inviteToken();
    expect((await b.call("POST", "/api/auth/register", { name: "鈴木", email: "s@example.com", password: "password-s", invite: token })).status).toBe(200);
    for (let i = 0; i < 5; i++) await b.call("POST", "/api/auth/login", { email: "s@example.com", password: "nope-nope" });
    expect((await b.call("POST", "/api/auth/login", { email: "s@example.com", password: "password-s" })).json.error).toMatch(/10分/);
  });

  it("招待リンクで入ったプロジェクトだけ見える。個人のデータは人ごと", async () => {
    const { pid, a, token } = await inviteToken();
    const b = browser();
    // 招待リンクから登録しても、「入る」まではプロジェクトに入らない
    const rb = await b.call("POST", "/api/auth/register", { name: "佐藤", email: "sato@example.com", password: "password-b", invite: token });
    expect(rb.json.member).toMatch(/^u\d+$/);
    // あとから来た人は、まだどのプロジェクトにも入っていない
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
