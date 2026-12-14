import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { coreDb } from "../src/db.js";
import { createApp } from "../src/server.js";
import { stats, statsLines, tracker } from "../src/stats.js";
import { setup } from "./helpers.js";

/**
 * 使われ方（src/stats.ts）。記録のしかたと、運営者が見る合計（npm run stats）を確かめる。
 * 合計には人ごとの値を入れない。
 */

type Core = ReturnType<typeof coreDb>;
const addUser = (core: Core, member: string, created: string) =>
  core.prepare("INSERT INTO users(email, name, pass_hash, member, lang, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(`${member}@example.com`, member, "x", member, "ja", `${created}T09:00:00.000Z`);
const rows = async (core: Core) =>
  (await core.prepare("SELECT day, who, kind, n FROM activity ORDER BY day, who, kind").all()) as { day: string; who: string; kind: string; n: number }[];

describe("使われ方：記録と合計", () => {
  it("使った日は1日に1回だけ書く。追加・出すはそのつど数える", async () => {
    const c = await setup();
    try {
      const core = coreDb(c.backend);
      let clock = Date.parse("2026-12-07T23:59:00Z");
      const act = tracker(core, () => new Date(clock));
      await act.open("u1");
      await act.open("u1");
      await act.open("");
      await act.mark("u1", "add");
      await act.mark("u1", "add");
      clock = Date.parse("2026-12-08T00:01:00Z");
      await act.open("u1");
      await act.mark("u1", "share");
      expect(await rows(core)).toEqual([
        { day: "2026-12-07", who: "u1", kind: "add", n: 2 },
        { day: "2026-12-07", who: "u1", kind: "open", n: 1 },
        { day: "2026-12-08", who: "u1", kind: "open", n: 1 },
        { day: "2026-12-08", who: "u1", kind: "share", n: 1 },
      ]);
      // 別のプログラム（Vercel の別の実行）が同じ日に書いても、1行のまま
      await tracker(core, () => new Date(clock)).open("u1");
      expect((await rows(core)).filter((r) => r.kind === "open")).toHaveLength(2);
    } finally {
      void c.backend.close();
    }
  });

  it("合計：登録・追加・出す・「もう誰かが聞いています」・2週目に戻った人", async () => {
    const c = await setup();
    try {
      const core = coreDb(c.backend);
      expect(await stats(core, new Date("2026-12-01T00:00:00Z"))).toEqual({ since: "", registered: 0, added: 0, shared: 0, asked: 0, returned: 0, eligible: 0 });
      // 記録を始める前に登録した人（2週目は数えない）
      await addUser(core, "old", "2026-10-01");
      // 11/01 に登録：8日目（11/08）に使った → 戻った
      await addUser(core, "a", "2026-11-01");
      // 11/02 に登録：7日目（11/08）と15日目（11/16）だけ → 2週目ではない
      await addUser(core, "b", "2026-11-02");
      // 11/03 に登録：14日目（11/16）に使った → 戻った
      await addUser(core, "c", "2026-11-03");
      // 11/20 に登録：まだ14日たっていない（数えない）
      await addUser(core, "d", "2026-11-20");
      const at = (day: string) => tracker(core, () => new Date(`${day}T12:00:00Z`));
      await at("2026-11-01").open("a");
      await at("2026-11-08").open("a");
      await at("2026-11-08").open("b");
      await at("2026-11-16").open("b");
      await at("2026-11-16").open("c");
      await at("2026-11-27").open("d");
      await at("2026-11-02").mark("a", "add");
      await at("2026-11-03").mark("a", "add");
      await at("2026-11-08").mark("b", "add");
      await at("2026-11-08").mark("b", "share");
      await at("2026-11-08").mark("b", "asked");
      await at("2026-11-16").mark("b", "asked");
      const s = await stats(core, new Date("2026-12-01T00:00:00Z"));
      expect(s).toEqual({ since: "2026-11-01", registered: 5, added: 2, shared: 1, asked: 2, returned: 2, eligible: 3 });
      expect(statsLines(s)).toEqual([
        "使われ方（記録を始めた日: 2026-11-01）",
        "  登録した人数: 5",
        "  1件以上追加した人数: 2",
        "  グループに出した人数: 1",
        "  「もう誰かが聞いています」が出た回数: 2",
        "  登録から2週目に戻った人数: 2 / 3（登録から14日以上たった人のうち）",
        "  追加した人数・出した人数は、記録を始めた日からの数です（日は協定世界時）。",
      ]);
      // 合計だけで、人ごとの値は出さない
      expect(statsLines(s).join("\n")).not.toMatch(/\b(old|a|b|c|d)@|member/);
      expect(statsLines({ ...s, eligible: 0, returned: 0 })[5]).toBe("  登録から2週目に戻った人数: まだ数えられません（記録を始めてから14日たっていません）");
    } finally {
      void c.backend.close();
    }
  });
});

describe("使われ方：サーバーが書くところ", () => {
  let ctx: Awaited<ReturnType<typeof setup>>;
  let server: Server;
  let open: Server;
  let base = "";
  let baseOff = "";
  const clock = Date.parse("2026-12-07T10:00:00Z");

  function browser(to: () => string) {
    let cookie = "";
    const call = async <T = any>(method: string, url: string, body?: unknown, h: Record<string, string> = {}): Promise<{ status: number; json: T }> => {
      const r = await fetch(to() + url, {
        method,
        headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...(cookie ? { cookie } : {}), ...h },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const sc = r.headers.get("set-cookie") ?? "";
      if (sc) cookie = sc.split(";")[0]!;
      return { status: r.status, json: (await r.json()) as T };
    };
    return { call };
  }
  const listen = async (auth: boolean) => {
    const app = await createApp({ backend: ctx.backend, llm: ctx.llm, today: () => ctx.today, auth, now: () => new Date(clock) });
    return new Promise<Server>((ok) => {
      const s = app.listen(0, "127.0.0.1", () => ok(s));
    });
  };
  beforeAll(async () => {
    ctx = await setup();
    server = await listen(true);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    open = await listen(false);
    baseOff = `http://127.0.0.1:${(open.address() as AddressInfo).port}`;
  }, 60_000);
  afterAll(() => {
    server?.close();
    open?.close();
    void ctx?.backend.close();
  });

  it("使った日・追加（同じものは数えない）・出す・「もう誰かが聞いています」を書く。ログインなしでは書かない", async () => {
    const core = coreDb(ctx.backend);
    const person = async (name: string) => {
      const b = browser(() => base);
      const r = await b.call("POST", "/api/auth/register", { name, email: `${name}@example.com`, password: "password-1" });
      return { ...b, member: r.json.member as string };
    };
    const text = "あなた：円高になると輸出企業の株はどうなる？\nAI：円高は輸出企業の利益を減らしやすいので、株価は下がりやすくなります。";
    const a = await person("あ");
    const b = await person("い");
    const pid = (await a.call("POST", "/api/projects", { name: "記録の確かめ" })).json.id as number;
    // い をプロジェクトに入れる（招待リンクから）
    const token = (await a.call("GET", `/api/projects/${pid}/invite`)).json.token as string;
    expect((await b.call("POST", `/api/invites/${token}`)).status).toBe(200);

    const ca = await a.call("POST", "/api/convs/paste", { text });
    expect(ca.json.status).toBe("saved");
    expect((await a.call("POST", "/api/convs/paste", { text })).json.status).toBe("duplicate");
    const cb = await b.call("POST", "/api/convs/paste", { text });
    expect((await a.call("POST", "/api/group/share", { kind: "conv", id: ca.json.id }, { "x-project": String(pid) })).json.near).toEqual([]);
    expect((await b.call("POST", "/api/group/share", { kind: "conv", id: cb.json.id }, { "x-project": String(pid) })).json.near.length).toBeGreaterThan(0);

    const mine = (await rows(core)).filter((r) => r.who === a.member || r.who === b.member);
    const n = (who: string, kind: string) => mine.find((r) => r.who === who && r.kind === kind)?.n ?? 0;
    expect(mine.every((r) => r.day === "2026-12-07")).toBe(true);
    expect([n(a.member, "open"), n(a.member, "add"), n(a.member, "share"), n(a.member, "asked")]).toEqual([1, 1, 1, 0]);
    expect([n(b.member, "open"), n(b.member, "add"), n(b.member, "share"), n(b.member, "asked")]).toEqual([1, 1, 1, 1]);

    // ログインなし（AUTH=off）のサーバーでは書かない
    const before = (await rows(core)).length;
    const off = browser(() => baseOff);
    expect((await off.call("POST", "/api/convs/paste", { text: "あなた：複利とは？\nAI：利息にも利息が付くことです。" })).json.status).toBe("saved");
    expect((await rows(core)).length).toBe(before);

    const s = await stats(core, new Date(clock));
    expect(s).toMatchObject({ since: "2026-12-07", registered: 2, added: 2, shared: 2, asked: 1, eligible: 0 });
  });
});
