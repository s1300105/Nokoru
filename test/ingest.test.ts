import { beforeEach, describe, expect, it } from "vitest";
import { openDb, type DB } from "../src/db.js";
import { ingest } from "../src/ingest.js";
import { getDay } from "../src/repo.js";
import { MockProvider } from "../src/llm/mock.js";
import { readFileSync } from "node:fs";
import path from "node:path";
import { ROOT } from "../src/config.js";
import { FakeProvider, validOutput } from "./helpers.js";

const caseText = (name: string) => readFileSync(path.join(ROOT, "evals", "cases", `${name}.txt`), "utf8");
const count = (db: DB, table: string) => (db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;
const reasks = (db: DB) =>
  db.prepare(`SELECT question_id, on_date FROM review_events WHERE kind = 'reasked' ORDER BY id`).all() as {
    question_id: number;
    on_date: string;
  }[];

let db: DB;
const mock = new MockProvider();
beforeEach(() => {
  db = openDb(":memory:");
});

describe("取り込みと聞き直し", () => {
  it("取り込むと質問・概念・主張が保存され、呼び出しの記録が残る", async () => {
    const r = await ingest({ text: caseText("01-basic") }, { db, provider: mock, today: "2026-12-06" });
    expect(r.status).toBe("saved");
    expect(count(db, "questions")).toBe(3);
    expect(count(db, "claims")).toBe(1);
    const calls = db.prepare(`SELECT * FROM llm_calls`).all() as any[];
    expect(calls).toHaveLength(1);
    expect(calls[0].input_tokens).toBeGreaterThan(0);
    const day = getDay(db, "2026-12-06");
    expect(day[0].source).toBe("chatgpt");
    expect(day[0].promptVersion).toBe("v1");
    expect(day[0].items.map((i) => i.kind)).toEqual(["new", "new", "new"]);
  });

  it("翌日に同じ質問を含む会話を取り込むと、質問は増えず、元の質問に聞き直しを1回記録する", async () => {
    await ingest({ text: caseText("01-basic") }, { db, provider: mock, today: "2026-12-06" });
    const r = await ingest({ text: caseText("01-basic") }, { db, provider: mock, today: "2026-12-07" });
    expect(r.status).toBe("saved");
    expect(count(db, "questions")).toBe(3);
    expect(count(db, "claims")).toBe(1);
    expect(reasks(db)).toHaveLength(3);
    expect(reasks(db).every((e) => e.on_date === "2026-12-07")).toBe(true);
    const day2 = getDay(db, "2026-12-07");
    expect(day2[0].items.every((i) => i.kind === "repeat" && i.firstOn === "2026-12-06")).toBe(true);
    // 答えは元の質問のもの
    expect(day2[0].items[0].answer).toBe(getDay(db, "2026-12-06")[0].items[0].answer);
  });

  it("同じ日に貼り直しても何も増えない", async () => {
    await ingest({ text: caseText("01-basic") }, { db, provider: mock, today: "2026-12-06" });
    const before = ["conversations", "questions", "claims", "review_events", "conversation_items"].map((t) => count(db, t));
    const r = await ingest({ text: caseText("01-basic") }, { db, provider: mock, today: "2026-12-06" });
    expect(r.status).toBe("duplicate");
    const after = ["conversations", "questions", "claims", "review_events", "conversation_items"].map((t) => count(db, t));
    expect(after).toEqual(before);
  });

  it("聞き直しを記録した日に、もう一度貼り直しても重ねて記録しない", async () => {
    await ingest({ text: caseText("01-basic") }, { db, provider: mock, today: "2026-12-06" });
    await ingest({ text: caseText("01-basic") }, { db, provider: mock, today: "2026-12-07" });
    const r = await ingest({ text: caseText("01-basic") }, { db, provider: mock, today: "2026-12-07" });
    expect(r.status).toBe("duplicate");
    expect(reasks(db)).toHaveLength(3);
    expect(count(db, "conversations")).toBe(2);
  });

  it("言い回しの違う聞き直し（repeat_of）と新しい質問がまざる会話", async () => {
    await ingest({ text: caseText("01-basic") }, { db, provider: mock, today: "2026-12-06" });
    const r = await ingest({ text: caseText("04-repeat") }, { db, provider: mock, today: "2026-12-09" });
    expect(r.status === "saved" && [r.newQuestions, r.repeats]).toEqual([1, 1]);
    const items = getDay(db, "2026-12-09")[0].items;
    expect(items[0]).toMatchObject({ kind: "repeat", question: "SQLiteのWALモードって何？普通のモードと何が違うの？", firstOn: "2026-12-06" });
    expect(items[1]).toMatchObject({ kind: "new" });
  });

  it("元の質問が今日のものなら、同じ会話の続きとして何も記録せず、新しい質問だけ足す", async () => {
    await ingest({ text: caseText("01-basic") }, { db, provider: mock, today: "2026-12-06" });
    const r = await ingest({ text: caseText("04-repeat") }, { db, provider: mock, today: "2026-12-06" });
    expect(r.status === "saved" && [r.newQuestions, r.repeats]).toEqual([1, 0]);
    expect(reasks(db)).toHaveLength(0);
    expect(getDay(db, "2026-12-06")[1].items.map((i) => i.kind)).toEqual(["new"]);
  });

  it("概念名は正規化して1つにまとめる", async () => {
    const out = validOutput({
      items: [
        { ...validOutput().items[0], question: "質問A？", concepts: [" ＳＱＬｉｔｅ ", "WAL　モード"] },
        { ...validOutput().items[0], question: "質問B？", concepts: ["sqlite"] },
      ],
    });
    await ingest({ text: "会話" }, { db, provider: new FakeProvider([out]), today: "2026-12-06" });
    const names = (db.prepare(`SELECT name FROM concepts ORDER BY id`).all() as { name: string }[]).map((r) => r.name);
    expect(names).toEqual(["SQLite", "WAL モード"]);
    expect(count(db, "question_concepts")).toBe(3);
  });

  it("まとめられなかったときは何も保存せず、呼び出しの記録だけ残す", async () => {
    await expect(
      ingest({ text: "会話" }, { db, provider: new FakeProvider([{ bad: true }]), today: "2026-12-06" }),
    ).rejects.toThrow();
    expect(count(db, "conversations")).toBe(0);
    expect(count(db, "questions")).toBe(0);
    expect(count(db, "llm_calls")).toBe(2);
  });

  it("入口が渡した source と title を優先する", async () => {
    await ingest({ text: "会話", source: "Gemini", title: "入口の題" }, { db, provider: new FakeProvider([validOutput()]), today: "2026-12-06" });
    const c = getDay(db, "2026-12-06")[0];
    expect([c.source, c.title]).toEqual(["gemini", "入口の題"]);
  });
});
