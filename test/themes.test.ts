import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { ROOT } from "../src/config.js";
import { advance, jobView, stage, start, upload } from "../src/convs/bulk.js";
import { importConv, type Ctx } from "../src/convs/importer.js";
import { parseFile, parsePaste } from "../src/convs/parse.js";
import { sortByAi } from "../src/convs/sort.js";
import { deleteConvs } from "../src/convs/store.js";
import { groupDb, personalDb, type DB } from "../src/db.js";
import * as group from "../src/group.js";
import { createLlm, LlmError } from "../src/llm/index.js";
import type { LlmProvider, LlmRequest } from "../src/llm/types.js";
import { createNote, saveNote } from "../src/notes.js";
import { SAMPLE } from "../scripts/make-sample.js";
import { setup } from "./helpers.js";

/**
 * テーマ分けを AI が決める流れ。本物の AI は呼ばず、決まった答えを返す代わりの AI（fake）で確かめる。
 * 仕事の見分けは、頼まれた出力の形（groups・title・rels）で行う。
 */
type Answer = (kind: "sort" | "name" | "other", req: LlmRequest, items: { n: number; text: string }[]) => unknown;
function fake(answer: Answer) {
  const calls: { kind: string; req: LlmRequest }[] = [];
  const provider: LlmProvider = {
    name: "fake",
    async generateJson(req) {
      const props = (req.jsonSchema.properties ?? {}) as Record<string, unknown>;
      const kind = "groups" in props ? "sort" : "title" in props ? "name" : "other";
      calls.push({ kind, req });
      // 「分けるもの:」のあとの「番号. 題」を読む
      const items = [...(req.user.split("分けるもの:")[1] ?? "").matchAll(/^(\d+)\. (.*)$/gm)].map((m) => ({ n: Number(m[1]), text: m[2]! }));
      return { json: answer(kind as "sort" | "name" | "other", req, items), stop: "end" };
    },
  };
  return { llm: createLlm("live", provider), calls, sorts: () => calls.filter((c) => c.kind === "sort") };
}
/** 題ごとにテーマを答える（知らない題は答えない） */
const byTitle = (themeOf: (title: string) => string | undefined) => (items: { n: number; text: string }[]) => {
  const groups = new Map<string, number[]>();
  for (const it of items) {
    const t = themeOf(it.text);
    if (t) groups.set(t, [...(groups.get(t) ?? []), it.n]);
  }
  return { groups: [...groups].map(([theme, ns]) => ({ theme, items: ns })) };
};
const named = (theme: string) => ({ title: "題", summary: "要約です。", theme, clues: [] });
const themesOf = async (db: DB) =>
  Object.fromEntries(
    ((await db.prepare("SELECT t.name, COUNT(*) n FROM convs c JOIN themes t ON t.id = c.theme_id GROUP BY t.name").all()) as { name: string; n: number }[]).map((r) => [r.name, Number(r.n)]),
  );

describe("テーマ分けを AI に頼む", () => {
  it("AI を使わないとき・頼めなかったときは、分けない", async () => {
    expect(await sortByAi(createLlm("mock"), [], ["円高と株価"], { single: true })).toBeNull();
    const down = fake(() => {
      throw new LlmError("混み合っています");
    });
    expect(await sortByAi(down.llm, [], ["円高と株価"], { single: true })).toBeNull();
    expect(await sortByAi(fake(() => ({ groups: [] })).llm, [], [], { single: true })).toBeNull();
  });

  it("答えのなかった番号・おかしな番号は入れない。同じ番号は先のテーマにする", async () => {
    const f = fake(() => ({ groups: [{ theme: "「運動」", items: [1, 3, 0, 99] }, { theme: "仕事", items: [3, 4] }] }));
    const got = await sortByAi(f.llm, [{ name: "仕事", examples: ["会議の進め方"] }], ["走る距離", "献立", "膝の張り", "議題"], { single: false });
    expect([...got!]).toEqual([[0, "運動"], [2, "運動"], [3, "仕事"]]);
    // 今あるテーマと例、1件だけのテーマを作らない指示が渡る
    expect(f.calls[0]!.req.user).toContain("- 仕事（例：会議の進め方）");
    expect(f.calls[0]!.req.user).toContain("1件だけのために新しいテーマは作らず");
  });

  it("AI に見せる今のテーマに「その他」は入れない（新しい話題まで「その他」に入れてしまうため）", async () => {
    const f = fake((_k, _r, items) => ({ groups: [{ theme: "勉強", items: items.map((it) => it.n) }] }));
    await sortByAi(f.llm, [{ name: "その他", examples: [] }, { name: "運動", examples: ["走る距離"] }], ["英単語の覚え方"], { single: true });
    expect(f.calls[0]!.req.user).toContain("- 運動（例：走る距離）");
    expect(f.calls[0]!.req.user).not.toContain("- その他");
    // 1件ずつ決めるときは、指示に「その他」という言葉を出さない（例にない話題まで「その他」に入れてしまうため）。話題がなければ「なし」
    expect(f.calls[0]!.req.user).toContain("話題のないものだけ、テーマ名を「なし」に");
    expect(f.calls[0]!.req.user + f.calls[0]!.req.system).not.toContain("その他");
    // テーマが「その他」だけなら、まだないと伝える
    await sortByAi(f.llm, [{ name: "その他", examples: [] }], ["英単語の覚え方"], { single: true });
    expect(f.calls[1]!.req.user).toContain("すでにあるテーマ:\n（まだない）");
  });

  it("テーマ名のかわりに指示の言葉が返ってきたら、テーマにしない（「その他」へ）", async () => {
    const f = fake(() => ({ groups: [{ theme: "新しいテーマ名", items: [1] }, { theme: "（新しいテーマ）", items: [2] }, { theme: "お金", items: [3] }] }));
    const got = await sortByAi(f.llm, [], ["NISAの枠", "読書の続け方", "医療費控除"], { single: true });
    expect([...got!]).toEqual([[0, "その他"], [1, "その他"], [2, "お金"]]);
    // 指示には、名前の付け方を例で示す（「新しいテーマ名」という言葉は、そのまま返されやすいので書かない）
    expect(f.calls[0]!.req.system).toContain("例：お金、仕事、健康、家事、学習、趣味、旅行など");
    expect(f.calls[0]!.req.system).not.toContain("新しいテーマ名");
  });

  it("AI に渡す題と例は、個人情報を伏せる", async () => {
    const f = fake((_k, _r, items) => ({ groups: [{ theme: "仕事", items: items.map((it) => it.n) }] }));
    const got = await sortByAi(f.llm, [{ name: "仕事", examples: ["田中さんへの返信"] }], ["佐藤さんに taro@example.com で送る件", "電話は 03-1234-5678"], { single: true });
    expect([...got!]).toEqual([[0, "仕事"], [1, "仕事"]]);
    const sent = f.calls[0]!.req.user;
    for (const raw of ["田中", "佐藤", "taro@example.com", "03-1234-5678"]) expect(sent).not.toContain(raw);
    expect(sent).toContain("1. ［名前］さんに ［メールアドレス］ で送る件");
    expect(sent).toContain("2. 電話は ［電話番号］");
    expect(sent).toContain("- 仕事（例：［名前］さんへの返信）");
  });

  it("多いときは小分けにし、最初の組で決めたテーマを残りの組に見せる。頼めなかった組は入らない", async () => {
    const texts = Array.from({ length: 450 }, (_, i) => `話${i}`);
    let n = 0;
    const f = fake((_k, _r, items) => {
      // 3回目（最後の組）は失敗する
      if (++n === 3) throw new LlmError("混み合っています");
      return { groups: [{ theme: "料理", items: items.map((it) => it.n) }] };
    });
    const got = (await sortByAi(f.llm, [], texts, { single: false }))!;
    expect(f.calls).toHaveLength(3);
    expect(f.calls[0]!.req.user).toContain("（まだない）");
    expect(f.calls[1]!.req.user).toContain("- 料理（例：話0／話1／話2）");
    expect(got.size).toBe(400);
    expect(got.get(0)).toBe("料理");
  });
});

describe("AI が決めたテーマに置く", () => {
  const sample = (today: string) => parseFile("conversations.json", readFileSync(path.join(ROOT, "public", "samples", "chatgpt-export.json")), today);
  const truth = new Map(SAMPLE.map((s) => [s.title, s.theme]));

  it("まとめて追加：AI の分け方がテーマの候補になり、1件だけの新しいテーマと答えのなかったものは「その他」へ", async () => {
    const base = await setup();
    // 「冷凍のコツ」は 1件だけの新しいテーマ、「PERの見方」は答えなし
    const f = fake((kind, _r, items) =>
      kind === "sort" ? byTitle((t) => (t === "冷凍のコツ" ? "冷凍" : t === "PERの見方" ? undefined : truth.get(t)))(items) : kind === "name" ? named("べつのテーマ") : { rels: [] },
    );
    const ctx: Ctx = { ...base, llm: f.llm };
    const parsed = sample(ctx.today);
    const { id } = await upload(ctx.db, null, parsed.source, parsed.convs);
    const job = (await stage(ctx, id))!;
    expect(f.sorts()).toHaveLength(1);
    expect(Object.fromEntries(job.themes.map((t) => [t.name, t.n]))).toEqual({ 日経株価: 7, 仕事: 4, 運動: 4, 家事: 2, その他: 2 });

    await start(ctx, id, { keys: job.themes.map((t) => t.key), period: "all", mask: true });
    for (let i = 0; i < 50 && (await jobView(ctx.db, id))!.status === "running"; i++) await advance(ctx, id, 0);
    expect((await jobView(ctx.db, id))!.status).toBe("done");
    // 置くときは、決めたテーマのまま（1件ごとの AI の答えのテーマは使わない）。同じ名前のテーマは 1 つだけ
    expect(await themesOf(ctx.db)).toEqual({ 日経株価: 7, 仕事: 4, 運動: 4, 家事: 2, その他: 2 });
    expect(await ctx.db.prepare("SELECT name FROM themes GROUP BY name HAVING COUNT(*) > 1").all()).toEqual([]);
    await base.backend.close();
  });

  it("まとめて追加：AI に頼めなかったときは、似た会話どうしでまとめる", async () => {
    const base = await setup();
    const f = fake((kind) => {
      if (kind === "sort") throw new LlmError("混み合っています");
      return { names: [] };
    });
    const parsed = sample(base.today);
    const { id } = await upload(base.db, null, parsed.source, parsed.convs);
    const job = (await stage({ ...base, llm: f.llm }, id))!;
    expect(job.count).toBe(parsed.convs.length);
    expect(job.themes.reduce((a, t) => a + t.n, 0)).toBe(parsed.convs.length);
    await base.backend.close();
  });

  it("1件の追加：AI が選んだテーマに置く。今あるテーマは、例と一緒に AI に見せる", async () => {
    const base = await setup();
    const f = fake((kind, req) => (kind === "name" ? named(/走/.test(req.user.split("会話:")[1]!) ? "運動" : "日経株価") : { rels: [] }));
    const ctx: Ctx = { ...base, llm: f.llm };
    const add = (text: string) => importConv(ctx, parsePaste(text, ctx.today));
    await add("あなた：円高になると株はなぜ下がる？\nAI：輸出企業の利益が減るためです。");
    await add("あなた：週に何回走ればいい？\nAI：週3回が続けやすいです。");
    // 文字の並びは株の話に近くても、AI が選んだテーマに置く
    await add("あなた：円高の日は走るのをやめて株を見るべき？ 走る時間は？\nAI：走る時間は朝がおすすめです。");
    expect(await themesOf(ctx.db)).toEqual({ 日経株価: 1, 運動: 2 });
    const last = f.calls.filter((c) => c.kind === "name").at(-1)!.req.user;
    expect(last).toContain("- 日経株価（例：題）");
    // 「その他」は話題のテーマではないので、見せない
    expect(last).not.toContain("- その他");
    await base.backend.close();
  });

  it("1件の追加：テーマ名のかわりに指示の言葉が返ってきたら、「その他」に置く（題と要約はそのまま使う）", async () => {
    const base = await setup();
    const f = fake((kind, req) => (kind === "name" ? named(/こんにちは/.test(req.user) ? "なし" : "新しいテーマ名") : { rels: [] }));
    const r = await importConv({ ...base, llm: f.llm }, parsePaste("あなた：新NISAのつみたて投資枠とは？\nAI：毎月こつこつ買うための枠です。", base.today));
    expect(r.status).toBe("saved");
    expect(r.warning).toBeUndefined();
    expect(await themesOf(base.db)).toEqual({ その他: 1 });
    expect(((await base.db.prepare("SELECT title FROM convs").get()) as { title: string }).title).toBe("題");
    // 話題のない会話は、AI が「なし」と答える。これも「その他」に置く
    await importConv({ ...base, llm: f.llm }, parsePaste("あなた：こんにちは\nAI：こんにちは。ご用は何でしょうか。", base.today));
    expect(await themesOf(base.db)).toEqual({ その他: 2 });
    const sys = f.calls.find((c) => c.kind === "name")!.req.system;
    expect(sys).toContain("例：お金、仕事、健康、家事、学習、趣味、旅行など");
    expect(sys).toContain("何も聞いていない会話のときだけ「なし」と書く");
    // 指示に「新しいテーマ名」「その他」という言葉は出さない（そのまま返されたり、例にない話題の入れ物にされたりするため）
    expect(sys).not.toContain("新しいテーマ名");
    expect(sys).not.toContain("その他");
    await base.backend.close();
  });

  it("聞いたことを消すと、空になったテーマは片付く。「その他」は空でも残る（地図に出すため）", async () => {
    const base = await setup();
    const f = fake((kind) => (kind === "name" ? named("運動") : { rels: [] }));
    const ctx: Ctx = { ...base, llm: f.llm };
    const names = async () => ((await ctx.db.prepare("SELECT name FROM themes ORDER BY id").all()) as { name: string }[]).map((r) => r.name);
    const c = await importConv(ctx, parsePaste("あなた：週に何回走ればいい？\nAI：週3回が続けやすいです。", ctx.today));
    expect(await names()).toEqual(["その他", "運動"]);
    await deleteConvs(ctx.db, [c.id!]);
    expect(await names()).toEqual(["その他"]);
    await base.backend.close();
  });

  it("1件の追加：AI に頼めなかったときは、仮の名前で置き、理由を返す", async () => {
    const base = await setup();
    const f = fake(() => {
      throw new LlmError("混み合っています");
    });
    const r = await importConv({ ...base, llm: f.llm }, parsePaste("あなた：PERって何？\nAI：株価収益率のことです。", base.today));
    expect(r.status).toBe("saved");
    expect(r.warning).toContain("混み合っています");
    expect(await themesOf(base.db)).toEqual({ その他: 1 });
    await base.backend.close();
  });

  it("ノートの保存：元の聞いたことがなければ AI がテーマを選び、あればそのテーマに置く", async () => {
    const base = await setup();
    const f = fake((kind, _r, items) => (kind === "sort" ? byTitle(() => "仕事")(items) : kind === "name" ? named("運動") : { rels: [] }));
    const ctx: Ctx = { ...base, llm: f.llm };
    const themeOfNote = async (id: number) =>
      ((await ctx.db.prepare("SELECT t.name FROM notes n JOIN themes t ON t.id = n.theme_id WHERE n.id = ?").get(id)) as { name: string }).name;
    const part = { key: "p0", kind: "sum", label: "", text: "会議の前に問いを1つ決める。", x: 40, y: 130, w: 320, fromConv: null };

    const a = await createNote(ctx.db, ctx.today, { title: "会議の進め方", parts: [part] });
    await saveNote(ctx, a);
    expect(await themeOfNote(a)).toBe("仕事");
    expect(f.sorts()).toHaveLength(1);
    expect(f.sorts()[0]!.req.user).toContain("1. 会議の進め方：会議の前に問いを1つ決める。");
    expect(f.sorts()[0]!.req.user).toContain("1件だけでも作ってかまいません");
    // 保存し直しても、テーマは選び直さない
    await saveNote(ctx, a);
    expect(f.sorts()).toHaveLength(1);

    const c = await importConv(ctx, parsePaste("あなた：週に何回走ればいい？\nAI：週3回が続けやすいです。", ctx.today));
    const b = await createNote(ctx.db, ctx.today, { title: "走る回数", sideConv: c.id, parts: [{ ...part, text: "週3回が続けやすい。" }] });
    await saveNote(ctx, b);
    expect(await themeOfNote(b)).toBe("運動");
    expect(f.sorts()).toHaveLength(1);
    await base.backend.close();
  });
});

describe("グループのカテゴリを AI が決める", () => {
  it("出したときに、まだ決まっていないものをまとめて分ける。頼めなかったら、次に出したときにもう一度頼む", async () => {
    const base = await setup();
    let down = true;
    const f = fake((kind, _r, items) => {
      if (kind === "name") return named("その他");
      if (kind !== "sort") return { rels: [] };
      if (down) throw new LlmError("混み合っています");
      return byTitle((t) => (/走|膝/.test(t) ? "運動" : "お金"))(items);
    });
    const dbs = new Map<string, DB>([["a", base.db]]);
    const personal = (m: string) => dbs.get(m) ?? dbs.set(m, personalDb(base.backend, m)).get(m)!;
    const g = groupDb(base.backend, 1);
    const as = (me: string): group.GCtx => ({ g, pid: 1, me, llm: f.llm, today: base.today, personal });
    const put = async (me: string, title: string, text: string) => {
      const c = await importConv({ db: personal(me), llm: f.llm, today: base.today }, parsePaste(text, base.today));
      await personal(me).prepare("UPDATE convs SET title = ? WHERE id = ?").run(title, c.id);
      return group.share(as(me), "conv", c.id);
    };
    const cats = async () => (await group.shelf(as("a"))).map((c) => [c.name, c.items.map((i) => i.title)]);

    // AI に頼めないあいだは、近いものどうしでまとめ、最初のものの題が名前になる
    await put("a", "走る回数", "あなた：週に何回走ればいい？\nAI：週3回が続けやすいです。");
    await put("b", "固定金利と変動金利", "あなた：固定金利と変動金利の違いは？\nAI：固定は返済額が変わりません。");
    expect(await cats()).toEqual([["固定金利と変動金利", ["固定金利と変動金利"]], ["走る回数", ["走る回数"]]]);

    // 頼めるようになったら、次に出したときに、まだのものもまとめて分ける
    down = false;
    await put("c", "膝の張り", "あなた：走った翌日に膝が張るのはなぜ？\nAI：速さが合っていないことがあります。");
    expect(await cats()).toEqual([["運動", ["膝の張り", "走る回数"]], ["お金", ["固定金利と変動金利"]]]);
    expect(f.sorts().at(-1)!.req.user).toContain("1. 走る回数\n2. 固定金利と変動金利\n3. 膝の張り");
    // 地図の円も同じまとまり
    expect((await group.teamMap(as("a"))).themes.map((t) => t.name).sort()).toEqual(["お金", "運動"]);

    // 決まったあとは、新しく出したものだけを、今あるカテゴリを見せて頼む。出し直しでは頼まない
    const n = f.sorts().length;
    await put("a", "住宅ローンの借り換え", "あなた：住宅ローンは借り換えたほうがいい？\nAI：金利差と手数料で決まります。");
    expect(f.sorts()).toHaveLength(n + 1);
    expect(f.sorts().at(-1)!.req.user).toContain("- 運動（例：走る回数／膝の張り）");
    expect(f.sorts().at(-1)!.req.user).toContain("1. 住宅ローンの借り換え");
    expect(f.sorts().at(-1)!.req.user).not.toContain("2. ");
    const first = (await g.prepare("SELECT src FROM items WHERE by = 'a' AND title = '走る回数'").get()) as { src: number };
    await group.share(as("a"), "conv", first.src);
    expect(f.sorts()).toHaveLength(n + 1);
    expect((await cats()).map((c) => c[0]).sort()).toEqual(["お金", "運動"]);
    await base.backend.close();
  });
});
