import { describe, expect, it } from "vitest";
import { EngineError, runEngine } from "../src/engine/integrate.js";
import { checkRefs, engineJsonSchema, validateShape, type RefContext } from "../src/engine/schema.js";
import { kinds } from "../src/kinds.js";
import { FakeProvider, validOutput } from "./helpers.js";

const ctx: RefContext = {
  nodes: new Map([["n1", "判断"]]),
  mountains: new Set(["m1"]),
  parts: new Map([["p5", "n1"]]),
};

describe("型の定義（kinds/*.yaml）", () => {
  it("判断と概念を読み、どちらにも「その他」の枠がある", () => {
    const k = kinds();
    expect([...k.keys()].sort()).toEqual(["判断", "概念"].sort());
    expect(k.get("判断")!.slots.map((s) => s.id)).toEqual(["goal", "options", "pro", "con", "concl", "revisit", "other"]);
    for (const kind of k.values()) expect(kind.slots.at(-1)!.id).toBe("other");
    expect(k.get("判断")!.slots[0]).toMatchObject({ label: "目的", ask: "何のための判断？", required: true });
  });
});

describe("出力の検証", () => {
  it("形が正しければ通る", () => {
    const v = validateShape(validOutput());
    expect(v.ok).toBe(true);
  });

  it("字数の上限を日本語1文字=1字で数える", () => {
    const v = validateShape(validOutput({ parts: [{ node: "new1", slot: "what", text: "あ".repeat(81), unverified: false, replaces: null }] }));
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.problems[0]).toContain("80字以内");
  });

  it("AI に渡す JSON Schema は余分なキーを許さず、source は enum", () => {
    const s = engineJsonSchema() as any;
    expect(s.additionalProperties).toBe(false);
    expect(s.properties.source.enum).toEqual(["claude", "chatgpt", "gemini", "other"]);
    expect(s.$schema).toBeUndefined();
  });

  it("部品の置き場所の誤り（ないノード、型にない枠）は直してもらう", () => {
    const v = validateShape(
      validOutput({
        parts: [
          { node: "n9", slot: "what", text: "a", unverified: false, replaces: null },
          { node: "n1", slot: "what", text: "b", unverified: false, replaces: null },
          { node: "new1", slot: "what", text: "c", unverified: false, replaces: null },
        ],
      }),
    );
    if (!v.ok) throw new Error("shape");
    const r = checkRefs(v.value, ctx);
    expect(r.problems).toHaveLength(2);
    expect(r.problems[0]).toContain("n9");
    expect(r.problems[1]).toContain("goal, options");
  });

  it("部品のない新しいノード、型の名前の誤りは直してもらう", () => {
    const v = validateShape(validOutput({ new_nodes: [{ ref: "new1", kind: "手順", title: "t", mountain: "m9" }], parts: [] }));
    if (!v.ok) throw new Error("shape");
    const r = checkRefs(v.value, ctx);
    expect(r.problems.join("\n")).toMatch(/型は/);
    expect(r.problems.join("\n")).toMatch(/山「m9」/);
    expect(r.problems.join("\n")).toMatch(/部品が1つもありません/);
  });

  it("聞き直し・次の質問・線・replaces の誤りは黙って外す", () => {
    const v = validateShape(
      validOutput({
        parts: [{ node: "new1", slot: "what", text: "a", unverified: false, replaces: "p99" }],
        reasks: [
          { node: "new1", slot: "what", question: "新しいノードは聞き直しにならない" },
          { node: "n1", slot: "goal", question: "これは残る" },
        ],
        next_questions: [
          { node: "n1", slot: "other", question: "その他の枠には出さない" },
          { node: "new1", slot: "how", question: "残る" },
        ],
        links: [
          { from: "n1", to: "n1", type: "対比" },
          { from: "n1", to: "new1", type: "前提" },
          { from: "new1", to: "n1", type: "対比" },
        ],
      }),
    );
    if (!v.ok) throw new Error("shape");
    const r = checkRefs(v.value, ctx);
    expect(r.problems).toEqual([]);
    expect(r.output.parts[0].replaces).toBeNull();
    expect(r.output.reasks.map((x) => x.question)).toEqual(["これは残る"]);
    expect(r.output.next_questions.map((x) => x.question)).toEqual(["残る"]);
    expect(r.output.links).toEqual([{ from: "n1", to: "new1", type: "前提" }]);
    expect(r.dropped).toBe(5);
  });
});

describe("要約エンジンの呼び出し", () => {
  const input = { text: "あなた: 質問？\nAI: 答え", nodes: [], mountains: [] };

  it("違反があれば内容を添えて1回だけ頼み直す", async () => {
    const bad = validOutput({ parts: [{ node: "new1", slot: "goal", text: "a", unverified: false, replaces: null }] });
    const fake = new FakeProvider([bad, validOutput()]);
    const r = await runEngine(input, fake);
    expect(r.meta.attempts).toBe(2);
    expect(fake.requests[1].user[1]).toContain("parts.0.slot");
  });

  it("2回とも違反なら保存せずに知らせる", async () => {
    const fake = new FakeProvider([{}, {}]);
    await expect(runEngine(input, fake)).rejects.toBeInstanceOf(EngineError);
  });

  it("既存のノードと部品を参照つきで見せる", async () => {
    const fake = new FakeProvider([validOutput()]);
    await runEngine(
      {
        text: "会話",
        mountains: [{ ref: "m1", name: "データベース" }],
        nodes: [
          {
            ref: "n1",
            kind: "判断",
            title: "SQLiteを使うか",
            mountainRef: "m1",
            slots: [
              { slot: "goal", parts: [{ ref: "p5", text: "手元で動かす" }] },
              { slot: "pro", parts: [] },
            ],
          },
          { ref: "n2", kind: "概念", title: "WAL", mountainRef: "m1" },
        ],
      },
      fake,
    );
    const msg = fake.requests[0].user[0];
    expect(msg).toContain("m1 データベース");
    expect(msg).toContain("n1 [判断] SQLiteを使うか（山 m1）\n  goal: p5 手元で動かす\n  （空いた枠: pro）");
    expect(msg).toContain("n2 [概念] WAL（山 m1）（中身は省略）");
    expect(msg).toContain("goal 目的：何のための判断？（必須）");
  });
});
