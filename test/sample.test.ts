import { describe, expect, it } from "vitest";
import { seedSample } from "../src/sample/seed.js";
import { TEXT } from "../src/sample/text.js";
import { setup } from "./helpers.js";

/** A3：見本のデータ（npm run demo と、ログインせずに見るお試しが使う）。日本語と英語で、同じ作りのものが入る */
describe("見本のデータ", () => {
  const kana = /[぀-ヿ一-鿿]/;

  it("日本語と英語で、聞いたこと・ノート・プロジェクトの数がそろう", async () => {
    const out = [];
    for (const lang of ["ja", "en"] as const) {
      const { backend, llm } = await setup();
      out.push(await seedSample(backend, { lang, day0: "2026-12-07", llm }));
    }
    const [ja, en] = out;
    expect(ja!.convs).toBe(19);
    expect(en!.convs).toBe(19);
    expect(en!.notes).toBe(ja!.notes);
    expect(en!.projects.map((p) => p.items)).toEqual(ja!.projects.map((p) => p.items));
    expect(ja!.projects[0]!.items).toBeGreaterThan(20);
    expect(ja!.projects.map((p) => p.name)).toEqual(TEXT.ja.projects);
    expect(en!.projects.map((p) => p.name)).toEqual(TEXT.en.projects);
  }, 60_000);

  it("英語の見本には、日本語の文が混ざらない（テーマ「その他」の内部の名前は除く）", async () => {
    const { backend, llm } = await setup();
    await seedSample(backend, { lang: "en", day0: "2026-12-07", llm });
    const rows = async (sql: string) => (await backend.query(sql, [])).rows.map((r) => Object.values(r).join(" "));
    const texts = [
      ...(await rows(`SELECT title, summary FROM "m_a".convs`)),
      ...(await rows(`SELECT title FROM "m_b".convs`)),
      ...(await rows(`SELECT title FROM "m_c".notes`)),
      ...(await rows(`SELECT name FROM "m_a".themes WHERE name <> 'その他'`)),
      ...(await rows(`SELECT name FROM core.projects`)),
    ];
    expect(texts.length).toBeGreaterThan(30);
    expect(texts.filter((s) => kana.test(s))).toEqual([]);
  }, 60_000);

  it("英語と日本語の文は、同じ数の項目を持つ", () => {
    const { ja, en } = TEXT;
    expect(en.notes.length).toBe(ja.notes.length);
    expect(en.bcNotes.length).toBe(ja.bcNotes.length);
    expect(Object.keys(en.convs.b)).toEqual(Object.keys(ja.convs.b));
    expect(Object.keys(en.convs.c)).toEqual(Object.keys(ja.convs.c));
    expect(en.notes.map((n) => n.d)).toEqual(ja.notes.map((n) => n.d));
  });
});
