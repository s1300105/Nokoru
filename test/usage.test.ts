import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { addDays } from "../src/config.js";
import { importConv } from "../src/convs/importer.js";
import { parsePaste } from "../src/convs/parse.js";
import { coreDb } from "../src/db.js";
import { createLlm, LimitError } from "../src/llm/index.js";
import { nameConv, relate } from "../src/llm/tasks.js";
import type { LlmProvider, LlmRequest } from "../src/llm/types.js";
import { createNote } from "../src/notes.js";
import { startQuiz } from "../src/quiz.js";
import { createApp } from "../src/server.js";
import { DEFAULT_LIMITS, limitsFromEnv, metered, type Limits } from "../src/usage.js";
import { setup } from "./helpers.js";

/**
 * AI の利用の上限（1人1日・全体1日）。
 * 数え方（src/usage.ts）と、上限に達したときの動き（追加とテストは断る・分析は休む・まとめての追加は次の日に続ける）を確かめる。
 */

const chat = { text: "あなた：円高とは？\nAI：円の価値が上がることです。", themes: [], notes: [] };
const near = { target: { label: "基準", text: "円高とは？" }, items: [{ id: 1, label: "候補", text: "円安とは？" }] };
type Row = { who: string; kind: string; n: number; tokens_in: number; tokens_out: number };
const rowsOf = async (core: ReturnType<typeof coreDb>, day: string) =>
  ((await core.prepare("SELECT who, kind, n, tokens_in, tokens_out FROM ai_usage WHERE day = ?").all(day)) as Row[]).sort((a, b) => (a.who + a.kind < b.who + b.kind ? -1 : 1));

describe("AI の利用の上限：数え方", () => {
  it("上限は環境変数で変える。0 以上の整数でないものは、初めの値のまま", () => {
    expect(limitsFromEnv({})).toEqual(DEFAULT_LIMITS);
    expect(limitsFromEnv({ LIMIT_ADD: "10", LIMIT_QUIZ: " 0 ", LIMIT_ANALYSIS: "", LIMIT_ALL: "99999999999999" })).toEqual({ add: 10, quiz: 0, analysis: DEFAULT_LIMITS.analysis, all: 1_000_000_000 });
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(limitsFromEnv({ LIMIT_ADD: "-1", LIMIT_ALL: "many" })).toEqual(DEFAULT_LIMITS);
      expect(err).toHaveBeenCalledTimes(2);
      expect(String(err.mock.calls[0]![0])).toBe("LIMIT_ADD は 0 以上の整数で指定してください（今の値: -1）。初めの値の 200 を使います。");
    } finally {
      err.mockRestore();
    }
  });

  it("1人ごと・区分ごとに数え、上限で断る。断った分は数えない。次の日（UTC）に戻る", async () => {
    const c = await setup();
    try {
      const core = coreDb(c.backend);
      let who = "u1";
      let clock = Date.parse("2026-12-07T21:30:00Z");
      const llm = metered(createLlm("mock"), core, { add: 2, quiz: 1, analysis: 1, all: 100 }, () => who, () => new Date(clock));
      const add = () => llm.run(nameConv, chat);
      expect((await add()).title).toBe("円高とは");
      await add();
      const e = (await add().catch((x: unknown) => x)) as LimitError;
      expect(e).toBeInstanceOf(LimitError);
      expect(e.scope).toBe("add");
      // 21:30 から日が変わるまでは 2.5 時間（切り上げて 3）
      expect(e.message).toBe("今日追加できる数（2件）に達しました。約3時間後に、また追加できます。");
      // ほかの区分・ほかの人は、別に数える
      await llm.run(relate, near);
      expect(((await llm.run(relate, near).catch((x: unknown) => x)) as LimitError).message).toBe("今日の AI の分析の上限に達しました。約3時間後に、また使えます。");
      who = "u2";
      await add();
      expect(await rowsOf(core, "2026-12-07")).toEqual([
        { who: "*", kind: "all", n: 4, tokens_in: 0, tokens_out: 0 },
        { who: "u1", kind: "add", n: 2, tokens_in: 0, tokens_out: 0 },
        { who: "u1", kind: "analysis", n: 1, tokens_in: 0, tokens_out: 0 },
        { who: "u2", kind: "add", n: 1, tokens_in: 0, tokens_out: 0 },
      ]);
      // 日が変わると、また使える
      who = "u1";
      clock = Date.parse("2026-12-08T00:00:01Z");
      await add();
      expect(await rowsOf(core, "2026-12-08")).toEqual([
        { who: "*", kind: "all", n: 1, tokens_in: 0, tokens_out: 0 },
        { who: "u1", kind: "add", n: 1, tokens_in: 0, tokens_out: 0 },
      ]);
    } finally {
      void c.backend.close();
    }
  });

  it("全体の上限に達すると、だれも使えない。同時に来ても上限を超えない。0 なら使えない", async () => {
    const c = await setup();
    try {
      const core = coreDb(c.backend);
      let who = "";
      const now = () => new Date("2026-12-07T10:00:00Z");
      const llm = metered(createLlm("mock"), core, { add: 100, quiz: 100, analysis: 100, all: 5 }, () => who, now);
      const rs = await Promise.allSettled(
        Array.from({ length: 12 }, (_, i) => {
          who = `u${i % 3}`;
          return llm.run(nameConv, chat);
        }),
      );
      expect(rs.filter((r) => r.status === "fulfilled")).toHaveLength(5);
      const refused = rs.flatMap((r) => (r.status === "rejected" ? [r.reason as LimitError] : []));
      expect(refused).toHaveLength(7);
      expect(refused.every((e) => e instanceof LimitError && e.scope === "all")).toBe(true);
      expect(refused[0]!.message).toBe("今日は、Wakeline 全体で AI を使える上限に達しました。約14時間後に、また使えます。");
      const rows = await rowsOf(core, "2026-12-07");
      expect(rows[0]).toMatchObject({ who: "*", kind: "all", n: 5 });
      expect(rows.slice(1).reduce((a, r) => a + r.n, 0)).toBe(5);

      const none = metered(createLlm("mock"), core, { add: 0, quiz: 100, analysis: 100, all: 100 }, () => "u9", now);
      expect(((await none.run(nameConv, chat).catch((x: unknown) => x)) as LimitError).scope).toBe("add");
      expect((await rowsOf(core, "2026-12-07")).some((r) => r.who === "u9")).toBe(false);
    } finally {
      void c.backend.close();
    }
  });

  it("実際に使ったトークン数を、本人の行と全体の行に足す（返事が使えなかったときも）", async () => {
    const c = await setup();
    try {
      const core = coreDb(c.backend);
      let stop: "end" | "refusal" = "end";
      const provider: LlmProvider = {
        name: "fake",
        async generateJson() {
          return { json: { title: "題", summary: "要約です。", theme: "お金", clues: [] }, stop, usage: { input: 1200, output: 80 } };
        },
      };
      const llm = metered(createLlm("live", provider), core, DEFAULT_LIMITS, () => "u1", () => new Date("2026-12-07T10:00:00Z"));
      expect(llm.mode).toBe("live");
      expect((await llm.run(nameConv, chat)).theme).toBe("お金");
      stop = "refusal";
      await expect(llm.run(nameConv, chat)).rejects.toThrow("AI がこの依頼を断りました");
      expect(await rowsOf(core, "2026-12-07")).toEqual([
        { who: "*", kind: "all", n: 2, tokens_in: 2400, tokens_out: 160 },
        { who: "u1", kind: "add", n: 2, tokens_in: 2400, tokens_out: 160 },
      ]);
    } finally {
      void c.backend.close();
    }
  });
});

describe("AI の利用の上限：1回の呼び出しの大きさ", () => {
  it("テストで AI に見せるノートは、新しいものから 40 件まで", async () => {
    const c = await setup();
    try {
      const conv = await importConv(c, parsePaste("あなた：円高で株価が下がるのはなぜ？\nAI：輸出企業の利益が減るからです。", c.today), { mask: true });
      const theme = ((await c.db.prepare("SELECT theme_id FROM convs WHERE id = ?").get(conv.id)) as { theme_id: number }).theme_id;
      for (let i = 1; i <= 45; i++) {
        const id = await createNote(c.db, c.today, { title: `ノート${i}番`, sideConv: null, parts: [{ key: "p0", kind: "sum", label: "", text: `まとめ${i}`, x: 40, y: 130, w: 320, fromConv: null }], links: [] });
        await c.db.prepare("UPDATE notes SET status = 'saved', theme_id = ?, day = ? WHERE id = ?").run(theme, addDays("2026-09-30", i), id);
      }
      const reqs: LlmRequest[] = [];
      const provider: LlmProvider = {
        name: "fake",
        async generateJson(req) {
          reqs.push(req);
          return { json: { items: [{ question: "円高で株価が下がるのはなぜ？", convs: [conv.id] }] }, stop: "end" };
        },
      };
      await startQuiz({ ...c, llm: createLlm("live", provider) }, theme);
      const notes = reqs[0]!.user.split("ノート:\n")[1]!.split("\n");
      expect(notes).toHaveLength(40);
      // 古い 5 件は見せない。並びは古い順
      expect(notes[0]).toBe("- ノート6番：ノート6番 まとめ6");
      expect(notes[39]).toBe("- ノート45番：ノート45番 まとめ45");
    } finally {
      void c.backend.close();
    }
  });
});

/* ───── 画面からの使い方（ログインあり） ───── */

let server: Server;
let server0: Server;
let base = "";
let base0 = "";
let ctx: Awaited<ReturnType<typeof setup>>;
let clock = Date.parse("2026-12-07T10:00:00Z");
const DAY = 86_400_000;
const LIMITS: Limits = { add: 4, quiz: 2, analysis: 1, all: 1000 };

/** ブラウザ1つ分（クッキーを覚える）。to を変えると、同じクッキーで別のサーバーを呼ぶ */
function browser() {
  let cookie = "";
  const call = async <T = any>(method: string, url: string, body?: unknown, h: Record<string, string> = {}, to = base): Promise<{ status: number; json: T }> => {
    const r = await fetch(to + url, {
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
/** 登録した人（ブラウザと、個人のデータの名前） */
async function person(name: string) {
  const b = browser();
  const r = await b.call("POST", "/api/auth/register", { name, email: `${name}@example.com`, password: "password-1" });
  expect(r.status).toBe(200);
  return { ...b, member: r.json.member as string };
}
const paste = (b: { call: ReturnType<typeof browser>["call"] }, q: string, h: Record<string, string> = {}, to = base) =>
  b.call("POST", "/api/convs/paste", { text: `あなた：${q}\nAI：${q.replace(/[？?]$/, "")}の答えです。` }, h, to);
const usage = async (member: string, kind: string, day: string) =>
  ((await coreDb(ctx.backend).prepare("SELECT n FROM ai_usage WHERE day = ? AND who = ? AND kind = ?").get(day, member, kind)) as { n: number } | undefined)?.n ?? 0;

beforeAll(async () => {
  ctx = await setup();
  const listen = async (limits: Limits) => {
    const app = await createApp({ backend: ctx.backend, llm: ctx.llm, today: () => ctx.today, auth: true, limits, now: () => new Date(clock) });
    return new Promise<Server>((ok) => {
      const s = app.listen(0, "127.0.0.1", () => ok(s));
    });
  };
  server = await listen(LIMITS);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  // 同じデータベースで、全体の上限が 0 のサーバー（全体の上限に達したときの動きを確かめる）
  server0 = await listen({ add: 100, quiz: 100, analysis: 100, all: 0 });
  base0 = `http://127.0.0.1:${(server0.address() as AddressInfo).port}`;
}, 60_000);
afterAll(() => {
  server?.close();
  server0?.close();
  void ctx?.backend.close();
});

describe("AI の利用の上限：上限に達したとき", () => {
  it("追加：上限で断り、何も置かない。次の日にまた追加できる", async () => {
    const a = await person("add");
    for (const q of ["円高とは？", "複利とは？", "PERとは？", "配当とは？"]) expect((await paste(a, q)).json.status).toBe("saved");
    // もう追加してあるものは、AI を呼ばないので数えない
    expect((await paste(a, "円高とは？")).json.status).toBe("duplicate");
    const over = await paste(a, "国債とは？");
    expect(over.status).toBe(429);
    expect(over.json).toEqual({ error: "今日追加できる数（4件）に達しました。約14時間後に、また追加できます。", limit: "add" });
    expect((await paste(a, "国債とは？", { "x-lang": "en" })).json.error).toBe("You've reached today's limit for adding chats (4). You can add more in about 14 hours.");
    // ブラウザの拡張・ファイル1件からの追加も同じ
    expect((await a.call("POST", "/api/convs/capture", { text: "社債とは何かを聞いた答え", title: "社債" })).status).toBe(429);
    expect((await a.call("POST", "/api/convs/one", { conv: { source: "chatgpt", ai: "ChatGPT", title: "社債", day: "2026-12-01", turns: [{ role: "user", text: "社債とは？" }, { role: "ai", text: "会社の借金です。" }] } })).status).toBe(429);
    expect((await a.call("GET", "/api/state")).json.convs).toBe(4);
    expect(await usage(a.member, "add", "2026-12-07")).toBe(4);

    // ほかの人は、自分の数で追加できる
    const b = await person("add2");
    expect((await paste(b, "国債とは？")).json.status).toBe("saved");

    // 次の日
    clock += DAY;
    try {
      expect((await paste(a, "国債とは？")).json.status).toBe("saved");
      expect((await paste(a, "国債とは？", { "x-lang": "en" })).json.status).toBe("duplicate");
    } finally {
      clock -= DAY;
    }
  });

  it("テスト：出題と答え合わせを1回ずつ数え、上限で断る。断った答えは残らない", async () => {
    const b = await person("quiz");
    const c = await paste(b, "円高で株価が下がるのはなぜ？");
    const q = await b.call("POST", "/api/quiz", { conv: c.json.id });
    expect(q.status).toBe(200);
    const item = (await b.call("GET", `/api/quiz/${q.json.id}`)).json.items[0] as { id: number };
    expect((await b.call("POST", `/api/quiz/items/${item.id}/answer`, { answer: "円高で株価が下がるから" })).status).toBe(200);
    const over = await b.call("POST", `/api/quiz/items/${item.id}/answer`, { answer: "別の答え" });
    expect(over.status).toBe(429);
    expect(over.json).toEqual({ error: "今日テストに使える回数の上限に達しました。約14時間後に、また使えます。", limit: "quiz" });
    expect((await b.call("GET", `/api/quiz/${q.json.id}`)).json.items[0].answer).toBe("円高で株価が下がるから");
    expect((await b.call("POST", "/api/quiz", { conv: c.json.id })).status).toBe(429);
    expect(await usage(b.member, "quiz", "2026-12-07")).toBe(2);
    // 追加は別に数えているので、使える
    expect((await paste(b, "複利とは？")).json.status).toBe("saved");
  });

  it("分析：上限に達しても保存はでき、つながりだけ休む。地図の分析は、次の日にやり直す", async () => {
    const p = await person("rel");
    const note = async (text: string) => {
      const { json: n } = await p.call("POST", "/api/notes", {});
      await p.call("PUT", `/api/notes/${n.id}`, { title: "円高と株価", parts: [{ key: "p0", kind: "sum", label: "", text, x: 40, y: 130, w: 320 }], links: [] });
      return { id: n.id as number, saved: await p.call("POST", `/api/notes/${n.id}/save`) };
    };
    // 1つ目は比べる相手がない。2つ目で AI に関係を聞く（1回）
    expect((await note("円高になると輸出企業の利益が減り、株価が下がりやすい。")).saved.json.warning).toBe("");
    expect((await note("円高になると輸出企業の利益が減るので、株価は下がりやすい。")).saved.json.warning).toBe("");
    expect(await usage(p.member, "analysis", "2026-12-07")).toBe(1);
    // 3つ目：保存はでき、つながりは作らずに理由を知らせる
    const third = await note("円高になると輸出企業の利益が減って、株価が下がりやすい。");
    expect(third.saved.status).toBe(200);
    expect(third.saved.json.ref).toBe(`n${third.id}`);
    expect(third.saved.json.warning).toBe("ほかのノートとのつながりは、あとで作ります（今日の AI の分析の上限に達しました。約14時間後に、また使えます。）");
    expect((await p.call("GET", "/api/state")).json.notes).toBe(3);

    // 地図の分析：上限の間は何も言わずに休み、結果を覚えない
    expect((await p.call("GET", `/api/map/analysis/n${third.id}`)).status).toBe(200);
    expect(await usage(p.member, "analysis", "2026-12-07")).toBe(1);
    clock += DAY;
    try {
      // 次の日に開くと、AI に聞く（1回）。その結果は覚えるので、もう一度開いても聞かない
      const lines = (await p.call("GET", `/api/map/analysis/n${third.id}`)).json.lines as unknown[];
      expect(lines.length).toBeGreaterThan(0);
      expect(await usage(p.member, "analysis", "2026-12-08")).toBe(1);
      expect((await p.call("GET", `/api/map/analysis/n${third.id}`)).json.lines).toEqual(lines);
      expect(await usage(p.member, "analysis", "2026-12-08")).toBe(1);
    } finally {
      clock -= DAY;
    }
  });

  it("まとめての追加：上限で休み、次の日に続きから置く（二重にならない）", async () => {
    const p = await person("bulk");
    const topics = ["円高", "複利", "配当", "国債", "投資信託", "為替"];
    const convs = topics.map((w, i) => ({
      source: "chatgpt",
      ai: "ChatGPT",
      title: `${w}のしくみ`,
      day: `2026-11-${String(10 + i).padStart(2, "0")}`,
      turns: [
        { role: "user", text: `${w}のしくみを教えて。連絡は taro${i}@example.com まで。` },
        { role: "ai", text: `${w}は、お金の動きのひとつです。` },
      ],
    }));
    const up = await p.call("POST", "/api/import/upload", { source: "chatgpt", convs });
    const { json: job } = await p.call("POST", `/api/import/${up.json.id}/stage`);
    expect(job.count).toBe(6);
    // 期間は、始めたときの日で決める（何日かに分けて置いても、選んだ範囲が変わらない）
    const started = await p.call("POST", `/api/import/${job.id}/start`, { keys: job.themes.map((t: { key: string }) => t.key), period: "3m", mask: true });
    expect(started.json.options.since).toBe("2026-09-06");

    let j = started.json;
    for (let i = 0; i < 20 && j.status === "running" && !j.paused; i++) j = (await p.call("GET", `/api/import/${job.id}`)).json;
    // 4件置いたところで休む（処理は進行中のまま）
    expect(j.status).toBe("running");
    expect(j.paused).toBe("今日追加できる数（4件）に達しました。約14時間後に、また追加できます。");
    expect(j.total).toBe(6);
    expect(j.done).toBeGreaterThanOrEqual(3);
    expect(j.done).toBeLessThanOrEqual(4);
    // ホームの帯のために、休んでいることを返す
    expect((await p.call("GET", "/api/state")).json).toMatchObject({ convs: 4, running: job.id, paused: true });
    // 開き直しても、その日は休んだまま
    expect((await p.call("GET", "/api/import/latest")).json).toMatchObject({ id: job.id, status: "running", paused: j.paused });
    expect((await p.call("GET", "/api/state")).json.convs).toBe(4);

    clock += DAY;
    try {
      // 日が変わると、続きを置ける（休んでいない）
      expect((await p.call("GET", "/api/state")).json).toMatchObject({ convs: 4, running: job.id, paused: false });
      j = (await p.call("GET", "/api/import/latest")).json;
      for (let i = 0; i < 20 && j.status === "running" && !j.paused; i++) j = (await p.call("GET", `/api/import/${job.id}`)).json;
      expect(j).toMatchObject({ status: "done", paused: "", done: 6, total: 6 });
      expect(j.result).toMatchObject({ placed: 6, masked: 6 });
      expect((await p.call("GET", "/api/state")).json).toMatchObject({ convs: 6, running: null, paused: false });
      expect(await usage(p.member, "add", "2026-12-08")).toBe(2);
    } finally {
      clock -= DAY;
    }
  });

  it("全体の上限：追加とテストは断り、ノートの保存はできる", async () => {
    const p = await person("all");
    expect((await paste(p, "円高とは？")).json.status).toBe("saved");
    const note = async (to: string) => {
      const { json: n } = await p.call("POST", "/api/notes", {}, {}, to);
      await p.call("PUT", `/api/notes/${n.id}`, { title: "複利の力", parts: [{ key: "p0", kind: "sum", label: "", text: "複利は、利息にも利息がつくので、長く続けるほど増え方が大きくなる。", x: 40, y: 130, w: 320 }], links: [] }, {}, to);
      return p.call("POST", `/api/notes/${n.id}/save`, undefined, {}, to);
    };
    expect((await note(base)).json.warning).toBe("");

    // 全体の上限が 0 のサーバー（同じデータ・同じログイン）
    const over = await paste(p, "国債とは？", {}, base0);
    expect(over.status).toBe(429);
    expect(over.json).toEqual({ error: "今日は、Wakeline 全体で AI を使える上限に達しました。約14時間後に、また使えます。", limit: "all" });
    const c = (await p.call("GET", "/api/convs", undefined, {}, base0)).json.convs[0] as { id: number };
    expect((await p.call("POST", "/api/quiz", { conv: c.id }, {}, base0)).json.limit).toBe("all");
    const saved = await note(base0);
    expect(saved.status).toBe(200);
    expect(saved.json.warning).toBe("ほかのノートとのつながりは、あとで作ります（今日は、Wakeline 全体で AI を使える上限に達しました。約14時間後に、また使えます。）");
    expect((await p.call("GET", "/api/state", undefined, {}, base0)).json).toMatchObject({ convs: 1, notes: 2 });
  });
});
