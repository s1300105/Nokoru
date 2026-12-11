import { describe, expect, it } from "vitest";
import { makeBlueprint } from "../src/blueprint.js";
import { importConv } from "../src/convs/importer.js";
import { parsePaste } from "../src/convs/parse.js";
import { openDb, type DB } from "../src/db.js";
import * as group from "../src/group.js";
import { BLUEPRINT, getNote, saveNote, updateNote } from "../src/notes.js";
import { setup } from "./helpers.js";

/** A・B・C さんの個人のデータと、グループのデータ */
function team() {
  const base = setup();
  const dbs = new Map<string, DB>([["a", base.db]]);
  const personal = (m: string) => {
    if (!dbs.has(m)) dbs.set(m, openDb(":memory:"));
    return dbs.get(m)!;
  };
  const g = group.openGroupDb(":memory:");
  const as = (me: string): group.GCtx => ({ g, me, llm: base.llm, today: base.today, personal });
  const ctx = (me: string) => ({ db: personal(me), llm: base.llm, today: base.today });
  return { as, ctx, personal };
}

describe("グループ", () => {
  it("出すと、ほかの人の近いもの・食い違いが見つかり、まとめる人のノートが答えになる", async () => {
    const t = team();
    const a = await importConv(t.ctx("a"), parsePaste("あなた：円高になると日経平均はどうなる？\nChatGPT：円高になると輸出企業の利益が減るので、日経平均は下がることが多いです。", "2026-12-01"));
    const b = await importConv(
      t.ctx("b"),
      parsePaste("あなた：円高で日経平均は下がる？\nChatGPT：円高でも日経平均が下がるとは限らないです。輸出企業の利益が減っても、ほかの理由で上がることがあります。", "2026-12-02"),
    );
    // 出す前に、伏せた中身を確かめられる
    const pv = group.previewShare(t.as("a"), "conv", a.id);
    expect(pv).toMatchObject({ kind: "conv", shared: null });
    expect(pv.text).toContain("日経平均");

    const sa = await group.share(t.as("a"), "conv", a.id, { memo: "合ってる？", unsure: true });
    expect(sa.near).toEqual([]);
    const sb = await group.share(t.as("b"), "conv", b.id, {});
    expect(sb.near.map((n) => n.by)).toEqual(["Aさん"]);
    expect(sb.conflicts.length).toBe(1);
    const [c] = group.conflictList(t.as("c"));
    expect(c!.a.by).toBe("Aさん");
    expect(c!.b.quote).toContain("限らない");

    // 出し直しても増えない
    await group.share(t.as("a"), "conv", a.id, { memo: "合ってる？", unsure: true });
    expect(group.shelf(t.as("c")).length).toBe(2);
    expect(group.conflictList(t.as("c")).length).toBe(1);

    // 確かめた結果
    group.judge(t.as("c"), c!.id, "both", "条件しだい");
    expect(group.conflictList(t.as("a"))[0]).toMatchObject({ verdict: "both", judgedBy: "Cさん" });

    // C さんがまとめる → 自分のノートに下書き → 保存するとチームに出て、答えになる
    expect(() => group.writeFor(t.as("c"), sa.id)).toThrow();
    group.take(t.as("c"), sa.id, true);
    expect(() => group.take(t.as("b"), sa.id, true)).toThrow(/Cさん/);
    const { id: nid } = group.writeFor(t.as("c"), sa.id);
    const n = getNote(t.personal("c"), nid)!;
    expect(n.teamFor).toBe(`item:${sa.id}`);
    expect(n.parts.find((p) => p.kind === "none")!.label).toBe("Aさんが聞いたこと");
    // まとめが空のうちは出さない
    expect(await group.shareTeamNote(t.as("c"), nid)).toEqual({ shared: false });
    updateNote(t.personal("c"), nid, { ...n, parts: n.parts.map((p) => (p.kind === "sum" ? { ...p, text: "円高は輸出企業に逆風。でも日経平均は下がるとは限らない。" } : p)) });
    await saveNote(t.ctx("c"), nid);
    const r = await group.shareTeamNote(t.as("c"), nid);
    expect(r).toMatchObject({ shared: true });
    const row = group.shelf(t.as("a")).find((x) => x.id === sa.id)!;
    expect(row).toMatchObject({ taker: "Cさん", answer: { by: "Cさん" } });
    // まとまっていない聞いたことが上
    expect(group.shelf(t.as("a"))[0]!.id).toBe(sb.id);
  });

  it("チームの ？：近い ？ をまとめ、調べた人のノートで全員の設計図が埋まる", async () => {
    const t = team();
    const ba = await makeBlueprint(t.ctx("a"), "新しい家計簿アプリを作りたい", true);
    const bb = await makeBlueprint(t.ctx("b"), "新しい家計簿アプリを作りたい", true);
    await group.share(t.as("a"), "note", ba.id);
    await group.share(t.as("b"), "note", bb.id);
    expect(group.shelf(t.as("a")).map((x) => x.kind)).toEqual(["bp", "bp"]);
    const gaps = await group.teamGaps(t.as("c"));
    expect(gaps.length).toBeGreaterThan(0);
    const g0 = gaps[0]!;
    expect(g0.count).toBe(2);

    await group.claimGap(t.as("c"), g0.ref, true);
    await expect(group.claimGap(t.as("a"), g0.ref, true)).rejects.toThrow(/Cさん/);
    const { id: nid } = await group.writeGap(t.as("c"), g0.ref);
    const n = getNote(t.personal("c"), nid)!;
    updateNote(t.personal("c"), nid, { ...n, parts: n.parts.map((p) => (p.kind === "sum" ? { ...p, text: "調べた答え" } : p)) });
    await group.shareTeamNote(t.as("c"), nid);

    for (const [m, id] of [["a", ba.id], ["b", bb.id]] as const) {
      const bp = getNote(t.personal(m), id)!;
      expect(bp.template).toBe(BLUEPRINT);
      const filled = bp.parts.filter((p) => p.bp?.team);
      expect(filled.length).toBeGreaterThan(0);
      expect(filled[0]).toMatchObject({ kind: "sum", text: "調べた答え", bp: { state: "known", team: { by: "Cさん" } } });
    }
    const after = await group.teamGaps(t.as("a"));
    expect(after.find((x) => x.ref === g0.ref)!.answer).toMatchObject({ by: "Cさん" });
  });
});
