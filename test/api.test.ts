import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/server.js";
import { setup } from "./helpers.js";

let server: Server;
let base = "";
const ctx = setup();

const call = async <T = any>(method: string, url: string, body?: unknown, project?: number): Promise<{ status: number; json: T }> => {
  const headers: Record<string, string> = { ...(body === undefined ? {} : { "content-type": "application/json" }), ...(project ? { "x-project": String(project) } : {}) };
  const r = await fetch(base + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, json: (await r.json()) as T };
};

beforeAll(async () => {
  const app = await createApp({ db: ctx.db, llm: ctx.llm, today: () => ctx.today });
  await new Promise<void>((ok) => {
    server = app.listen(0, "127.0.0.1", () => ok());
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 60_000);
afterAll(() => {
  server?.close();
  ctx.db.close();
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
    expect((await call("POST", "/api/convs/capture", { text: " ", turns: [] })).status).toBe(400);
    const share = await fetch(base + "/share?title=a&text=b", { redirect: "manual" });
    expect(share.headers.get("location")).toBe("/#/share?title=a&text=b");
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
});
