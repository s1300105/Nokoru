import { readdirSync, readFileSync, statSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ROOT } from "../src/config.js";
import { markFiller } from "../src/convs/filler.js";
import { parseFile, type RawTurn } from "../src/convs/parse.js";
import { maskPii } from "../src/convs/pii.js";
import { sortByAi } from "../src/convs/sort.js";
import { themeByName } from "../src/convs/store.js";
import { EN as SERVER } from "../src/en.js";
import { withLang } from "../src/lang.js";
import { NgramEmbedder, dot } from "../src/embed.js";
import { createLlm } from "../src/llm/index.js";
import { gradeAnswer, makeQuiz, nameConv, relate, versionOf } from "../src/llm/tasks.js";
import type { LlmProvider, LlmRequest } from "../src/llm/types.js";
import { kindNameNow } from "../src/notes.js";
import { createApp } from "../src/server.js";
import { SAMPLE, toChatGptExport, type C } from "../scripts/make-sample.js";
import { SAMPLE_EN } from "../src/sample/convs-en.js";
import { EN as SCREEN } from "../web/en.js";
import { setup } from "./helpers.js";

/**
 * 英語と日本語の切り替え。既定は英語（試験のほかの部分は、test/setup.ts で日本語にして動かしている）。
 * ここでは、訳の漏れがないこと、英語で頼んだときの返事と AI への指示が英語になることを確かめる。
 */
const JA = /[぀-ヿ一-鿿]/;

function filesIn(dir: string, out: string[] = []): string[] {
  for (const f of readdirSync(dir)) {
    const p = path.join(dir, f);
    if (statSync(p).isDirectory()) filesIn(p, out);
    else if (/\.tsx?$/.test(f) && !/(^|\/)en\.ts$/.test(p)) out.push(p);
  }
  return out;
}
const STR = String.raw`"((?:[^"\\]|\\.)*)"`;
const unq = (s: string) => JSON.parse(`"${s}"`) as string;
/** ファイルの中の t("…")・tx("…")・tc("場所", "…") の文（訳を引く言葉） */
function keysOf(file: string, dict: Record<string, unknown>): string[] {
  const src = readFileSync(file, "utf8");
  const out = [...src.matchAll(new RegExp(String.raw`\b(?:t|tx)\(\s*${STR}`, "g"))].map((m) => unq(m[1]!));
  for (const m of src.matchAll(new RegExp(String.raw`\btc\(\s*${STR}\s*,\s*${STR}`, "g"))) {
    const at = `${unq(m[2]!)}＠${unq(m[1]!)}`;
    out.push(at in dict ? at : unq(m[2]!));
  }
  return out;
}
const slots = (s: string) => [...new Set(s.match(/\{\d+\}/g) ?? [])].sort().join("");

describe("訳", () => {
  it("サーバーの文には、すべて英語の訳がある", () => {
    const keys = filesIn(path.join(ROOT, "src")).flatMap((f) => keysOf(f, SERVER));
    expect(keys.length).toBeGreaterThan(100);
    expect(keys.filter((k) => JA.test(k) && !(k in SERVER))).toEqual([]);
  });

  it("画面の文には、すべて英語の訳がある（画面でも動くサーバーの部分を含む）", () => {
    const shared = ["parse.ts", "filler.ts"].map((f) => path.join(ROOT, "src", "convs", f));
    const keys = [...filesIn(path.join(ROOT, "web")), ...shared].flatMap((f) => keysOf(f, SCREEN));
    expect(keys.length).toBeGreaterThan(400);
    expect(keys.filter((k) => JA.test(k) && !(k in SCREEN))).toEqual([]);
  });

  it("訳に日本語が残っていない。値を入れるところ（{0} など）は元の文と同じ", () => {
    for (const dict of [SERVER, SCREEN]) {
      for (const [ja, en] of Object.entries(dict)) {
        if (typeof en !== "string") continue;
        // 「日本語」は言語の名前。README の見出しの名前は、そのまま引く
        if (!/^(日本語|Node\.js 22)/.test(ja)) expect(JA.test(en), ja).toBe(false);
        expect(slots(en), ja).toBe(slots(ja.split("＠")[0]!));
      }
    }
  });
});

/* ───── サーバーの返事 ───── */

let server: Server;
let base = "";
let ctx: Awaited<ReturnType<typeof setup>>;
const call = async <T = any>(method: string, url: string, body?: unknown, lang?: string, cookie?: string): Promise<{ status: number; json: T; cookie: string }> => {
  const headers: Record<string, string> = { ...(body === undefined ? {} : { "content-type": "application/json" }), ...(lang ? { "x-lang": lang } : {}), ...(cookie ? { cookie } : {}) };
  const r = await fetch(base + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, json: (await r.json()) as T, cookie: (r.headers.get("set-cookie") ?? "").split(";")[0]! };
};

beforeAll(async () => {
  ctx = await setup();
  const app = await createApp({ backend: ctx.backend, llm: ctx.llm, today: () => ctx.today, auth: true });
  await new Promise<void>((ok) => {
    server = app.listen(0, "127.0.0.1", () => ok());
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 60_000);
afterAll(() => {
  server?.close();
  void ctx?.backend.close();
});

describe("サーバーの言語", () => {
  let cookie = "";

  it("画面が送る言語（x-lang）で返す。登録したときの言語を覚える", async () => {
    const en = await call("POST", "/api/auth/login", { email: "nobody@example.com", password: "password-1" }, "en");
    expect(en.json.error).toBe("The email address or password is incorrect.");
    const ja = await call("POST", "/api/auth/login", { email: "nobody@example.com", password: "password-1" }, "ja");
    expect(ja.json.error).toBe("メールアドレスかパスワードが違います。");

    const r = await call("POST", "/api/auth/register", { name: "Ann", email: "ann@example.com", password: "password-1" }, "en");
    expect(r.json.lang).toBe("en");
    cookie = r.cookie;
    expect((await call("GET", "/api/auth/me", undefined, undefined, cookie)).json.lang).toBe("en");
  });

  it("言語を送らない呼び出し（ブラウザの拡張）は、その人が選んだ言語で返す", async () => {
    const bad = { text: "" };
    expect((await call("POST", "/api/convs/paste", bad, undefined, cookie)).json.error).toBe("The chat to paste is empty.");
    expect((await call("POST", "/api/lang", { lang: "ja" }, "ja", cookie)).json.lang).toBe("ja");
    expect((await call("POST", "/api/convs/paste", bad, undefined, cookie)).json.error).toBe("貼り付ける聞いたことが空です。");
    // 画面が言語を送れば、そちらを使う
    expect((await call("POST", "/api/convs/paste", bad, "en", cookie)).json.error).toBe("The chat to paste is empty.");
    expect((await call("POST", "/api/lang", { lang: "fr" }, "en", cookie)).json.error).toBe("Choose a language.");
    await call("POST", "/api/lang", { lang: "en" }, "en", cookie);
  });

  it("英語の聞いたことを貼り付けると、名前と要約が英語の長さで付く。雛形と日付も英語", async () => {
    const text = "You: How does compound interest make savings grow faster over time?\nChatGPT: Interest is added to the balance, and the next interest is calculated on the larger balance. Over many years this snowballs.";
    const r = await call("POST", "/api/convs/paste", { text }, "en", cookie);
    expect(r.status).toBe(200);
    const list = (await call("GET", "/api/convs", undefined, "en", cookie)).json;
    const c = list.convs[0];
    expect(c.title).toBe("How does compound interest make savings grow faster over ti…");
    const one = (await call("GET", `/api/convs/${c.id}`, undefined, "en", cookie)).json;
    expect(JSON.stringify(one)).toContain("Interest is added to the balance, and the next interest is calculated on the larger balance.");
    // テーマを決めていないものの入り先は、保存の名前（その他）のまま返し、画面で訳す
    expect(list.themes.map((x: { name: string }) => x.name)).toContain("その他");

    const tpl = (await call("GET", "/api/templates", undefined, "en", cookie)).json;
    const builtin = (tpl.templates ?? tpl).filter((x: { builtin: boolean }) => x.builtin);
    expect(builtin.map((x: { name: string }) => x.name)).toEqual(["Concept update", "Toulmin", "KJ method", "Feynman", "Cornell"]);
    expect(JA.test(JSON.stringify(builtin))).toBe(false);
    // 同じ「根拠」でも、トゥールミンでは Grounds
    expect(builtin[1].items[0].label).toBe("Grounds");
    const ja = (await call("GET", "/api/templates", undefined, "ja", cookie)).json;
    expect((ja.templates ?? ja).filter((x: { builtin: boolean }) => x.builtin)[1].name).toBe("トゥールミン");
  });

  it("すべて消すときの確認の言葉は、その言語のもの（大文字と小文字は問わない）", async () => {
    expect((await call("POST", "/api/data/delete-convs", { confirm: "すべて" }, "en", cookie)).json.error).toBe("The confirmation word does not match.");
    expect((await call("POST", "/api/data/delete-convs", { confirm: "all" }, "en", cookie)).status).toBe(200);
  });
});

describe("ログインなしのときの言語", () => {
  it("画面で選んだ言語を覚え、言語を送らない呼び出し（ブラウザの拡張）に使う", async () => {
    const c = await setup();
    const app = await createApp({ backend: c.backend, llm: c.llm, today: () => c.today });
    const s = await new Promise<Server>((ok) => {
      const x = app.listen(0, "127.0.0.1", () => ok(x));
    });
    const at = `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
    const post = async (url: string, body: unknown, lang?: string) =>
      (await (await fetch(at + url, { method: "POST", headers: { "content-type": "application/json", ...(lang ? { "x-lang": lang } : {}) }, body: JSON.stringify(body) })).json()) as { error?: string };
    try {
      await post("/api/lang", { lang: "en" }, "en");
      expect((await post("/api/convs/capture", { turns: [] })).error).toBe("The chat that was sent is empty.");
      await post("/api/lang", { lang: "ja" }, "ja");
      expect((await post("/api/convs/capture", { turns: [] })).error).toBe("送られた会話が空です。");
    } finally {
      s.close();
      void c.backend.close();
    }
  });
});

/* ───── AI への指示 ───── */

function fake(answer: (req: LlmRequest) => unknown) {
  const calls: LlmRequest[] = [];
  const provider: LlmProvider = {
    name: "fake",
    async generateJson(req) {
      calls.push(req);
      return { json: answer(req), stop: "end" };
    },
  };
  return { llm: createLlm("live", provider), calls };
}

describe("AI への指示の言語", () => {
  it("英語のときは英語で頼み、選んだ種類は保存の名前（日本語）に直す", async () => {
    const f = fake(() => ({ title: "How compound interest grows savings", summary: "Asked how compound interest works.", theme: "none", clues: [{ note: 3, kind: "similar idea" }, { note: 4, kind: "bogus" }] }));
    const input = { text: "You: How does compound interest work?\nChatGPT: Interest earns interest.", themes: [{ name: "その他", examples: [] }, { name: "Money", examples: ["Index funds"] }], notes: [{ id: 3, title: "Savings", text: "Start early." }] };
    const out = await withLang("en", () => f.llm.run(nameConv, input));
    const req = f.calls[0]!;
    expect(JA.test(req.system + req.user + JSON.stringify(req.jsonSchema))).toBe(false);
    expect(req.user).toContain("Existing topics:\n- Money (e.g. Index funds)");
    expect(req.user).toContain("- [3] Savings: Start early.");
    // 話題がない（none）ものは「その他」へ。知らない種類は捨てる
    expect(out).toEqual({ title: "How compound interest grows savings", summary: "Asked how compound interest works.", theme: "その他", clues: [{ note: 3, kind: "似た考え" }] });

    // 日本語のときは、これまでと同じ日本語の指示
    await withLang("ja", () => f.llm.run(nameConv, input));
    expect(f.calls[1]!.system).toContain("あなたは、ある人が AI と交わした会話を、その人の地図に置くための係です。");
    expect(withLang("en", () => versionOf(nameConv))).toBe(`${nameConv.version}-en`);
    expect(withLang("ja", () => versionOf(nameConv))).toBe(nameConv.version);
  });

  it("テーマ分け：今あるテーマの名前は大文字と小文字が違っても同じとし、Other は「その他」にする", async () => {
    const f = fake(() => ({ groups: [{ theme: "money", items: [1] }, { theme: "Other", items: [2] }, { theme: "Cooking", items: [3] }, { theme: "new topic", items: [4] }] }));
    const themes = [{ name: "その他", examples: [] }, { name: "Money", examples: [] }];
    const got = await withLang("en", () => sortByAi(f.llm, themes, ["Index funds or ETFs?", "Hello", "How long to boil eggs", "Hmm"], { single: false }));
    expect([...got!]).toEqual([[0, "Money"], [1, "その他"], [2, "Cooking"], [3, "その他"]]);
    const req = f.calls[0]!;
    expect(JA.test(req.system + req.user)).toBe(false);
    expect(req.user).toContain('put it in "Other"');
    expect(req.user).toContain("Items:\n1. Index funds or ETFs?");
  });

  it("関係・テスト・答え合わせも、英語のときは英語で頼む", async () => {
    const f = fake((req) => {
      const props = (req.jsonSchema.properties ?? {}) as Record<string, unknown>;
      if ("rels" in props) return { rels: [{ id: 1, kind: "conflicting summary" }, { id: 2, kind: "none" }, { id: 3, kind: "?" }] };
      if ("items" in props) return { items: [{ question: "Why does compound interest speed up over time?", convs: [7] }] };
      return { verdict: "part", said: ["interest earns interest"], missing: [{ point: "the balance grows each period", src: 7, quote: "Interest is added to the balance." }], wrong: [], before: null };
    });
    await withLang("en", async () => {
      const rel = await f.llm.run(relate, { target: { label: "A", text: "a" }, items: [{ id: 1, label: "B", text: "b" }] });
      expect(rel.rels).toEqual([{ id: 1, kind: "相反するまとめ" }, { id: 2, kind: "なし" }]);
      const quiz = await f.llm.run(makeQuiz, { theme: "Money", convs: [{ id: 7, asks: ["How does compound interest work?"], times: 2, noted: false }], notes: [] });
      expect(quiz.items).toEqual([{ question: "Why does compound interest speed up over time?", convs: [7] }]);
      const grade = await f.llm.run(gradeAnswer, { question: "Why?", answer: "", sources: [{ id: 7, text: "Interest is added to the balance." }], notes: [] });
      expect(grade.verdict).toBe("part");
    });
    for (const req of f.calls) expect(JA.test(req.system + req.user + JSON.stringify(req.jsonSchema)), req.system.slice(0, 40)).toBe(false);
    expect(f.calls[1]!.user).toContain("- [7] asked 2 times · no note yet: How does compound interest work?");
    expect(f.calls[2]!.user).toContain("Answer: (I don't know)");
  });

  it("「その他」は、英語の言い方（Other）で来ても同じ入り先。テーマの名前は大文字と小文字を区別しない", async () => {
    const db = ctx.db;
    const now = "2026-12-01T00:00:00Z";
    const other = await themeByName(db, "その他", now);
    expect(await withLang("en", () => themeByName(db, "other", now))).toBe(other);
    const money = await themeByName(db, "Money", now);
    expect(await themeByName(db, "money", now)).toBe(money);
    expect(money).not.toBe(other);
  });
});

describe("英語の聞いたこと", () => {
  it("相づち・お礼と操作の指示を隠す（その言葉だけの発言に限る）", () => {
    const say = (text: string) => ({ role: "user" as const, text, hide: null as string | null });
    const turns = ["Thanks!", "Got it, thank you so much.", "OK, why?", "Okra recipe?", "continue please", "Moreover, why is that?", "Yes but why does it fall?"].map(say);
    expect(markFiller(turns as never).map((x: { hide?: string | null }) => x.hide ?? null)).toEqual(["aizuchi", "aizuchi", null, null, "ctrl", null, null]);
  });

  it("電話番号と敬称つきの名前を伏せる。年の並びや数の並びは伏せない", () => {
    const en = (s: string) => withLang("en", () => maskPii(s).text);
    expect(en("Call +1 (415) 555-2671, 415-555-2671 or +44 20 7946 0958.")).toBe("Call [phone number], [phone number] or [phone number].");
    expect(en("Ask Mr. Smith or Dr. Jane Doe at a.b@example.com")).toBe("Ask Mr. [name] or Dr. [name] at [email]");
    const same = "From 2019-2020, on 2025-12-13: 100 200 300, x +5 10 20, v1.2.3";
    expect(en(same)).toBe(same);
    expect(maskPii("2019-2020年と〒123-4567").text).toBe("2019-2020年と［郵便番号］");
  });

  it("敬称のない英語の名前も、名前の一覧と前後の言葉で伏せる（A5）", () => {
    const en = (s: string) => withLang("en", () => maskPii(s));
    expect(en("Can you help me reply to Sarah? She wants the report by Friday.").text).toBe("Can you help me reply to [name]? She wants the report by Friday.");
    expect(en("Rachel Thompson from finance approved the budget.").text).toBe("[name] from finance approved the budget.");
    expect(en("Hi Tom, the webhook that Fatima set up is failing.").text).toBe("Hi [name], the webhook that [name] set up is failing.");
    expect(en("my boss mike wants this today").text).toBe("my boss [name] wants this today");
    // 人だと分かる手がかりがあれば、ふつうの語と同じつづりの名前も伏せる
    expect(en("Could you summarize what Mark wrote in the thread?").text).toBe("Could you summarize what [name] wrote in the thread?");
    expect(en("Ask Mr. Smith and Grace.").count).toBe(2);
  });

  it("名前と同じつづりの、ふつうの語・地名・月・製品名・人の名前のついた用語は伏せない", () => {
    for (const s of [
      "Will this query use the index?",
      "Mark the task as done and grant access to the repo.",
      "We launch in Austin in April and in Paris in June.",
      "Is Julia faster than Python for this simulation?",
      "Explain the Taylor series and Bayes' theorem simply.",
      "How do I run Jenkins behind a proxy?",
    ])
      expect(withLang("en", () => maskPii(s)).count).toBe(0);
    // 日本語だけの文では、英語の一覧を使わない
    expect(maskPii("会議を短くするには、目的と終わる時刻を先に決めます。").count).toBe(0);
  });

  it("漏れることがある（英語圏以外の名前・ふつうの語と同じつづりで手がかりがない名前）。説明にそう書いてある", () => {
    expect(withLang("en", () => maskPii("Shirin and Farhad are presenting before me.")).count).toBe(0);
    expect(readFileSync(path.join(ROOT, "web", "Share.tsx"), "utf8")).toContain('t("名前は伏せきれないことがあります。出す前に中身を確かめてください")');
  });
});

describe("英語のサンプル", () => {
  it("日本語のサンプルと同じ形（件数・発言の並び・隠す発言・伏せる数）で、中身に日本語がない", () => {
    const read = (sample?: typeof SAMPLE_EN) => parseFile("conversations.json", new TextEncoder().encode(JSON.stringify(toChatGptExport(new Date("2026-12-06T12:00:00Z"), sample))), "2026-12-07").convs;
    const ja = read();
    const en = read(SAMPLE_EN);
    expect(en).toHaveLength(ja.length);
    const shape = (convs: typeof ja, l: "en" | "ja") => convs.map((c) => c.turns.map((t) => `${t.role}:${t.hide ?? ""}:${withLang(l, () => maskPii(t.text).count)}`));
    expect(shape(en, "en")).toEqual(shape(ja, "ja"));
    expect(en.filter((c) => JA.test(c.title + c.turns.map((t) => t.text).join("")))).toEqual([]);
  });

  it("配るファイル（public/samples）は、作る元と同じ中身", () => {
    for (const [name, sample] of [["chatgpt-export.json", undefined], ["chatgpt-export.en.json", SAMPLE_EN]] as const) {
      const file = JSON.parse(readFileSync(path.join(ROOT, "public", "samples", name), "utf8")) as { title: string }[];
      expect(file.map((c) => c.title)).toEqual(toChatGptExport(new Date("2026-12-01T12:00:00Z"), sample).map((c) => c.title));
    }
  });
});

describe("英語の文の近さ（簡易の埋め込み）", () => {
  const e = new NgramEmbedder();
  const sim = async (a: string, b: string) => {
    const [x, y] = await e.embed([a, b]);
    return dot(x!, y!);
  };
  /** サンプルの中の聞き直し（別々の聞いたことで、ほぼ同じことを聞いている組。何番目の聞いたことかで表す） */
  const reasks = async (sample: C[]) => {
    const turns = sample.flatMap((c, i) =>
      markFiller(c.turns.map(([r, text]): RawTurn => ({ role: r === "u" ? "user" : "ai", text })))
        .filter((t) => t.role === "user" && !t.hide)
        .map((t) => ({ conv: i + 1, text: t.text })),
    );
    const v = await e.embed(turns.map((t) => t.text));
    const parent = turns.map((_, i) => i);
    const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i]!)));
    for (let i = 0; i < turns.length; i++) for (let j = i + 1; j < turns.length; j++) if (turns[i]!.conv !== turns[j]!.conv && dot(v[i]!, v[j]!) >= e.th.same) parent[find(i)] = find(j);
    const groups = new Map<number, Set<number>>();
    turns.forEach((t, i) => groups.set(find(i), (groups.get(find(i)) ?? new Set<number>()).add(t.conv)));
    return [...groups.values()].filter((g) => g.size > 1).map((g) => [...g].sort((a, b) => a - b).join("+")).sort();
  };

  it("英語は単語で比べる。日本語と同じ目安のまま、言い換えた同じ質問だけが聞き直しになる", async () => {
    expect(await reasks(SAMPLE_EN)).toEqual(["15+16", "18+19", "2+4+8", "6+8", "9+10"]);
    // 語尾や言い回しが違っても同じ質問
    expect(await sim("How can I finish a meeting on time?", "What's the trick to finishing a meeting on time?")).toBeGreaterThanOrEqual(e.th.same);
    expect(await sim("Stock prices", "stock price")).toBeCloseTo(1, 5);
    // 話題が近いだけの質問は、同じ質問にしない
    expect(await sim("What heart rate should I aim for when running?", "Should I stretch before or after running?")).toBeLessThan(e.th.related);
    expect(await sim("Why do Japanese stocks fall when the yen gets stronger?", "Why does the yen get stronger when the Bank of Japan raises interest rates?")).toBeLessThan(e.th.same);
    // 関係のない質問どうしは、どの英文にもある言葉（what・how・the など）で近く見えない
    expect(await sim("What heart rate should I aim for when running?", "About how many days does make-ahead food keep in the fridge?")).toBeLessThan(0.05);
  });

  it("かな・漢字のある文は、これまでと同じ（文字の並びで比べる）", async () => {
    expect(await reasks(SAMPLE)).toEqual(["15+16", "2+4+8", "6+8", "9+10"]);
    expect(await sim("ストレッチは走る前と後、どっちにやるのがいい？", "結局、ストレッチは走る前と後のどっちにやるのがいいの？")).toBeCloseTo(0.924565, 5);
    expect(await sim("円高の日は、日経平均は必ず下がるの？", "円高の日って、日経平均は必ず下がるものなの？")).toBeCloseTo(0.735218, 5);
    // 英字のまじる日本語も同じ
    expect(await sim("PERが低い株は割安ってこと？", "PERの見方を教えて")).toBeCloseTo(0.133142, 5);
  });
});

describe("出したノートの部品の名前", () => {
  it("最初からある部品は、見る人の言語で出す。自分で付けた名前はそのまま", () => {
    expect(withLang("en", () => kindNameNow("q", "問い"))).toBe("Question");
    expect(withLang("ja", () => kindNameNow("sum", "Summary"))).toBe("まとめ");
    expect(withLang("en", () => kindNameNow("none", "Bさんが聞いたこと"))).toBe("Bさんが聞いたこと");
    expect(withLang("en", () => kindNameNow("u3", "問い"))).toBe("問い");
  });
});
