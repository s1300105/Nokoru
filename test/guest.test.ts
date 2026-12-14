import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { personalDb } from "../src/db.js";
import { createApp } from "../src/server.js";
import { rolledBack } from "../src/sql.js";
import { setup } from "./helpers.js";

let server: Server;
let base = "";
let ctx: Awaited<ReturnType<typeof setup>>;

const call = async <T = any>(method: string, url: string, h: Record<string, string> = {}, body?: unknown) => {
  const r = await fetch(base + url, {
    method,
    headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...h },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, json: (await r.json()) as T };
};

beforeAll(async () => {
  ctx = await setup();
  const app = await createApp({ backend: ctx.backend, llm: ctx.llm, today: () => ctx.today, auth: true, samples: true });
  await new Promise<void>((ok) => {
    server = app.listen(0, "127.0.0.1", () => ok());
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 60_000);
afterAll(() => new Promise<void>((ok) => server.close(() => ok())));

/** A3：ログインせずに見るお試し（「サンプルを見る」） */
describe("ログインせずに見るお試し", () => {
  it("x-sample がなければ、いつもどおりログインを求める", async () => {
    expect((await call("GET", "/api/auth/me")).json).toMatchObject({ auth: true, user: null });
    expect((await call("GET", "/api/convs")).status).toBe(401);
  });

  it("x-sample があれば、見本（ログインなし・A さん）を、その言語で見られる", async () => {
    const me = await call("GET", "/api/auth/me", { "x-sample": "en", "x-lang": "en" });
    expect(me.json).toMatchObject({ auth: false, user: null, member: "a" });
    const en = await call<{ title: string }[]>("GET", "/api/notes", { "x-sample": "en", "x-lang": "en" });
    expect(en.status).toBe(200);
    expect(en.json.map((n) => n.title)).toContain("Running distance");
    const ja = await call<{ title: string }[]>("GET", "/api/notes", { "x-sample": "ja", "x-lang": "ja" });
    expect(ja.json.map((n) => n.title)).toContain("ランニングの距離");
    // グループ：プロジェクトと共有の棚
    const ps = await call<{ projects: { id: number; name: string }[] }>("GET", "/api/projects", { "x-sample": "en" });
    expect(ps.json.projects.map((p) => p.name)).toEqual(["Team study group", "Household budget app"]);
    const shelf = await call<{ items: unknown[] }[]>("GET", "/api/group/shelf", { "x-sample": "en", "x-project": String(ps.json.projects[0]!.id) });
    expect(shelf.json.reduce((n, c) => n + c.items.length, 0)).toBeGreaterThan(20);
  }, 60_000);

  it("変える操作は「登録すると使えます」と断る。記録と言語の切り替えは、何もせずに受ける", async () => {
    const r = await call("POST", "/api/notes", { "x-sample": "en" }, { title: "x" });
    expect(r.status).toBe(403);
    expect(r.json.error).toBe("The sample is read-only. Sign up to use Wakeline with your own data.");
    const ja = await call("DELETE", "/api/convs/1", { "x-sample": "ja" });
    expect(ja.status).toBe(403);
    expect(ja.json.error).toContain("登録すると");
    expect((await call("POST", "/api/events", { "x-sample": "en" }, { name: "view", data: "home" })).json).toEqual({ ok: true });
    expect((await call("POST", "/api/lang", { "x-sample": "en" }, { lang: "ja" })).json).toEqual({ ok: true });
    // 見本はそのまま
    expect((await call<unknown[]>("GET", "/api/notes", { "x-sample": "en" })).json.length).toBe(8);
  }, 60_000);

  it("見本は、本番のデータベースに入らない", async () => {
    const r = await ctx.backend.query(`SELECT nspname FROM pg_namespace WHERE nspname LIKE 'm\\_%' OR nspname LIKE 'p\\_%'`, []);
    expect(r.rows.map((x) => x.nspname)).not.toContain("m_b");
    const p = await ctx.backend.query(`SELECT name FROM core.projects`, []);
    expect(p.rows.map((x) => x.name)).not.toContain("Team study group");
  });

  it("取り消し：中の書き込みは、終わったら残らない", async () => {
    const db = personalDb(ctx.backend, "zz");
    await db.ready();
    const got = await rolledBack(ctx.backend, async () => {
      await db.prepare("INSERT INTO kv(key, value) VALUES (?, ?)").run("k", "v");
      return ((await db.prepare("SELECT COUNT(*) n FROM kv WHERE key = 'k'").get()) as { n: number }).n;
    });
    expect(got).toBe(1);
    expect(((await db.prepare("SELECT COUNT(*) n FROM kv WHERE key = 'k'").get()) as { n: number }).n).toBe(0);
  });
});
