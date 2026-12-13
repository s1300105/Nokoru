import { unzipSync } from "fflate";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ROOT } from "../src/config.js";
import { parseFile } from "../src/convs/parse.js";
import { createApp } from "../src/server.js";
import { setup } from "./helpers.js";

let server: Server;
let base = "";
let ctx: Awaited<ReturnType<typeof setup>>;

const call = async <T = any>(method: string, url: string, body?: unknown, project?: number): Promise<{ status: number; json: T }> => {
  const headers: Record<string, string> = { ...(body === undefined ? {} : { "content-type": "application/json" }), ...(project ? { "x-project": String(project) } : {}) };
  const r = await fetch(base + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, json: (await r.json()) as T };
};

beforeAll(async () => {
  ctx = await setup();
  const app = await createApp({ backend: ctx.backend, llm: ctx.llm, today: () => ctx.today });
  await new Promise<void>((ok) => {
    server = app.listen(0, "127.0.0.1", () => ok());
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 60_000);
afterAll(() => {
  server?.close();
  void ctx?.backend.close();
});

describe("API", () => {
  it("画面と、組み立てたスクリプトを返す", async () => {
    const html = await (await fetch(base + "/")).text();
    expect(html).toContain('<div id="app">');
    const js = await fetch(base + "/app.js");
    expect(js.status).toBe(200);
    expect((await js.text()).length).toBeGreaterThan(1000);
    const st = await call("GET", "/api/state");
    expect(st.json).toMatchObject({ llmMode: "mock", convs: 0, notes: 0 });
  });

  it("貼り付け → 地図 → 取り消し", async () => {
    const r = await call("POST", "/api/convs/paste", { text: "あなた：日銀が利上げすると円高になるのはなぜ？\nChatGPT：金利差が広がると…" });
    expect(r.json.status).toBe("saved");
    const map = await call("GET", "/api/map");
    expect(map.json.nodes.map((n: { ref: string }) => n.ref)).toContain(r.json.ref);
    await call("POST", `/api/ops/${r.json.op}/undo`);
    expect((await call("GET", "/api/map")).json.nodes).toHaveLength(0);
  });

  it("ノートを作り、書き、保存し、書き出し、消す", async () => {
    const c = await call("POST", "/api/convs/paste", { text: "あなた：PERが低い株は割安ってこと？\nChatGPT：必ずしもそうとは言えません。" });
    const { json: n } = await call("POST", "/api/notes", { sideConv: c.json.id });
    await call("PUT", `/api/notes/${n.id}`, {
      title: "PERの見方",
      sideConv: c.json.id,
      parts: [{ key: "p0", kind: "sum", label: "", text: "PERが低いだけでは割安と言えない。", x: 40, y: 130, w: 320 }],
      links: [],
    });
    const saved = await call("POST", `/api/notes/${n.id}/save`);
    expect(saved.json.ref).toBe(`n${n.id}`);
    expect((await call("GET", "/api/notes?q=割安")).json.map((x: { id: number }) => x.id)).toEqual([n.id]);

    const ex = await call("GET", "/api/export");
    expect(ex.json.notes[0].title).toBe("PERの見方");
    expect(ex.json.convs[0].turns[0].text).toBe("PERが低い株は割安ってこと？");

    // 確かめの言葉がないと、まとめて消さない
    expect((await call("POST", "/api/data/delete-convs", { confirm: "はい" })).status).toBe(400);
    expect((await call("POST", "/api/data/delete-convs", { confirm: "すべて" })).json.deleted).toBe(1);
    await call("DELETE", `/api/notes/${n.id}`);
    expect((await call("GET", "/api/state")).json).toMatchObject({ convs: 0, notes: 0 });
  });

  it("プロジェクトごとに、出したものと地図が分かれる", async () => {
    const ps = await call("GET", "/api/projects");
    expect(ps.json.projects).toHaveLength(1);
    expect((await call("POST", "/api/projects", { name: " " })).status).toBe(400);
    const { json: p2 } = await call("POST", "/api/projects", { name: "家計簿アプリ" });
    expect((await call("GET", "/api/projects", undefined, p2.id)).json.current).toBe(p2.id);
    const c = await call("POST", "/api/convs/paste", { text: "あなた：家計簿アプリに要る機能は？\nChatGPT：入力の手軽さと、月ごとの集計です。" });
    // 出す先を選ぶ（今のプロジェクトは 1 のまま）
    const sh = await call("POST", "/api/group/share", { kind: "conv", id: c.json.id, to: p2.id });
    expect(sh.json.project).toBe(p2.id);
    expect((await call("GET", "/api/group/map", undefined, p2.id)).json.nodes).toHaveLength(1);
    expect((await call("GET", "/api/group/map")).json.nodes).toHaveLength(0);
    expect((await call("GET", "/api/group/shelf", undefined, p2.id)).json[0].items[0].title).toContain("家計簿");
  });

  it("拡張から送る：同じページを送り直すと、増えた発言だけ足す", async () => {
    const url = "https://example.test/c/abc?x=1";
    const turns = [
      { role: "user", text: "NISAの成長投資枠はどう使う？" },
      { role: "ai", text: "長く持つ投資信託や株に使えます。" },
    ];
    const a = await call("POST", "/api/convs/capture", { turns, title: "NISA", url, ai: "Claude" });
    expect(a.json.status).toBe("saved");
    const same = await call("POST", "/api/convs/capture", { turns, title: "NISA", url: "https://example.test/c/abc#end", ai: "Claude" });
    expect(same.json).toMatchObject({ status: "duplicate", id: a.json.id, added: 0 });
    const more = [...turns, { role: "user", text: "つみたて枠との違いは？" }, { role: "ai", text: "選べる商品と上限額が違います。" }];
    const b = await call("POST", "/api/convs/capture", { turns: more, title: "NISA", url, ai: "Claude" });
    expect(b.json).toMatchObject({ status: "extended", id: a.json.id, added: 2 });
    const c = await call("GET", `/api/convs/${a.json.id}`);
    expect(c.json.turns.map((t: { text: string }) => t.text)).toEqual(more.map((t) => t.text));
    expect(c.json.ai).toBe("Claude");
  });

  it("共有・選んだ文：目印がなければ、題を聞いたこと・文を答えにする", async () => {
    const r = await call("POST", "/api/convs/capture", { text: "金利が上がると債券の値段は下がります。", title: "金利と債券" });
    expect(r.json.status).toBe("saved");
    const c = await call("GET", `/api/convs/${r.json.id}`);
    expect(c.json.turns.map((t: { role: string; text: string }) => [t.role, t.text])).toEqual([
      ["user", "金利と債券"],
      ["ai", "金利が上がると債券の値段は下がります。"],
    ]);
    expect(c.json.ai).toBe("AI");
    // 拡張で文を選んで送ると、そのページの AI の名前が付く。文の中に目印があれば、そちらを使う
    const sel = await call("POST", "/api/convs/capture", { text: "満期まで持てば、額面どおりに戻ります。", title: "債券の満期", ai: "Gemini" });
    expect((await call("GET", `/api/convs/${sel.json.id}`)).json.ai).toBe("Gemini");
    const marked = await call("POST", "/api/convs/capture", { text: "あなた：複利とは？\nChatGPT：利息にも利息がつくことです。", title: "複利", ai: "Gemini" });
    expect((await call("GET", `/api/convs/${marked.json.id}`)).json.ai).toBe("ChatGPT");
    expect((await call("POST", "/api/convs/capture", { text: " ", turns: [] })).status).toBe(400);
    const share = await fetch(base + "/share?title=a&text=b", { redirect: "manual" });
    expect(share.headers.get("location")).toBe("/#/share?title=a&text=b");
  });

  it("下書き：保存していないノートのうち、書きかけのものだけを返す", async () => {
    const { json: empty } = await call("POST", "/api/notes", {});
    const { json: d } = await call("POST", "/api/notes", {});
    await call("PUT", `/api/notes/${d.id}`, { title: "書きかけ", parts: [], links: [] });
    const drafts = await call("GET", "/api/notes/drafts");
    expect(drafts.json.map((x: { id: number }) => x.id)).toEqual([d.id]);
    // 保存したノートの一覧には出ない
    expect((await call("GET", "/api/notes")).json.map((x: { id: number }) => x.id)).not.toContain(d.id);
    await call("DELETE", `/api/notes/${d.id}`);
    await call("DELETE", `/api/notes/${empty.id}`);
    expect((await call("GET", "/api/notes/drafts")).json).toEqual([]);
  });

  it("拡張のファイルを zip で配る", async () => {
    const r = await fetch(base + "/wakeline-extension.zip");
    expect(r.status).toBe(200);
    const files = unzipSync(new Uint8Array(await r.arrayBuffer()));
    expect(Object.keys(files).sort()).toEqual(expect.arrayContaining(["background.js", "icons/icon-48.png", "manifest.json", "options.html", "options.js"]));
    expect(JSON.parse(new TextDecoder().decode(files["manifest.json"])).manifest_version).toBe(3);
  });

  it("はじめの1件：1つの聞いたことだけから問いを作る", async () => {
    const c = await call("POST", "/api/convs/paste", { text: "あなた：インデックス投資とは？\nChatGPT：市場全体に連動する投資信託に投資する方法です。" });
    const q = await call("POST", "/api/quiz", { conv: c.json.id });
    expect(q.status).toBe(200);
    const quiz = await call("GET", `/api/quiz/${q.json.id}`);
    expect(quiz.json.items.length).toBeGreaterThan(0);
    expect((await call("POST", "/api/quiz", { conv: 99999 })).status).toBe(400);
  });

  it("おかしな入力には、日本語の理由を返す", async () => {
    const r = await call("POST", "/api/convs/paste", { text: "   " });
    expect(r.status).toBe(400);
    expect(r.json.error).toMatch(/空/);
    expect((await call("GET", "/api/notes/abc")).status).toBe(400);
  });

  it("はじめての取り込み：様子を聞くたびに少しずつ進み、最後まで置ける", async () => {
    // 画面がファイルを読み、2回に分けて送る
    const parsed = parseFile("conversations.json", readFileSync(path.join(ROOT, "public", "samples", "chatgpt-export.json")), ctx.today);
    const half = Math.ceil(parsed.convs.length / 2);
    const u1 = await call("POST", "/api/import/upload", { source: parsed.source, convs: parsed.convs.slice(0, half) });
    const u2 = await call("POST", "/api/import/upload", { job: u1.json.id, source: parsed.source, convs: [...parsed.convs.slice(half), { source: "x", turns: [] }] });
    expect(u2.json).toEqual({ id: u1.json.id, received: parsed.convs.length });
    const { json: job } = await call("POST", `/api/import/${u1.json.id}/stage`);
    expect(job.count).toBe(parsed.convs.length);
    const started = await call("POST", `/api/import/${job.id}/start`, { keys: job.themes.map((t: { key: string }) => t.key), period: "all", mask: true });
    expect(started.json.status).toBe("running");
    let j = started.json;
    for (let i = 0; i < 50 && j.status === "running"; i++) j = (await call("GET", `/api/import/${job.id}`)).json;
    expect(j.status).toBe("done");
    expect(j.done).toBe(j.total);
    expect(j.result.placed).toBe(j.total);
    // 2回目に聞いても、もう増えない
    expect((await call("GET", `/api/import/${job.id}`)).json.done).toBe(j.total);
    // 置き終えたら、受け取った会話の写しは消える
    expect(await ctx.db.prepare("SELECT COUNT(*) n FROM job_convs").get()).toEqual({ n: 0 });
    // もう一度同じファイルを送ると、すべて「すでにある」
    const again = await call("POST", "/api/import/upload", { source: parsed.source, convs: parsed.convs });
    expect((await call("POST", `/api/import/${again.json.id}/stage`)).json).toMatchObject({ count: 0, duplicates: parsed.convs.length });
  });

  it("地図に落とした1件の会話は、そのまま置く", async () => {
    const conv = { source: "claude", ai: "Claude", title: "金利", day: "2026-12-05", turns: [{ role: "user", text: "金利が上がると住宅ローンは？" }, { role: "ai", text: "変動金利なら返済額が増えます。" }] };
    const r = await call("POST", "/api/convs/one", { conv });
    expect(r.json.status).toBe("saved");
    expect((await call("POST", "/api/convs/one", { conv: { ...conv, day: "昨日" } })).status).toBe(400);
    // テキストのファイル（目印で発言を分けたもの）も置ける
    const text = parseFile("memo.txt", new TextEncoder().encode("あなた：固定金利と変動金利の違いは？\nAI：固定は返済額が変わらず、変動は金利に合わせて変わります。"), ctx.today);
    expect(text.convs).toHaveLength(1);
    expect((await call("POST", "/api/convs/one", { conv: text.convs[0] })).json.status).toBe("saved");
  });
});
