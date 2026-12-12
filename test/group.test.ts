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

describe("グループ：決めたこと・地図・はじめての人へ・テスト・今週", () => {
  it("決めることが埋まると記録され、地図・道すじ・テスト・今週に出る", async () => {
    const t = team();
    const ba = await makeBlueprint(t.ctx("a"), "チームの勉強会の進め方を決めたい", true);
    const bb = await makeBlueprint(t.ctx("b"), "チームの勉強会のやり方を決めたい", true);
    await group.share(t.as("a"), "note", ba.id);
    await group.share(t.as("b"), "note", bb.id);
    const gaps = await group.teamGaps(t.as("c"));
    const dec = gaps.find((g) => g.kind === "decide" && g.count === 2)!;
    expect(dec).toBeTruthy();
    await group.claimGap(t.as("c"), dec.ref, true);
    const { id: nid } = await group.writeGap(t.as("c"), dec.ref);
    const n = getNote(t.personal("c"), nid)!;
    updateNote(t.personal("c"), nid, { ...n, parts: n.parts.map((p) => (p.kind === "sum" ? { ...p, text: "週1回、30分で回す。" } : p)) });
    await group.shareTeamNote(t.as("c"), nid);

    // 決めたこと：2人の設計図それぞれに、C さんのノートを根拠に
    const ds = group.decisionList(t.as("a"));
    expect(ds.length).toBe(2);
    expect(ds[0]).toMatchObject({ text: "週1回、30分で回す。", by: "Cさん", basis: { title: dec.text } });
    // 埋まったあとも「決めること」の印が残る
    const part = getNote(t.personal("a"), ba.id)!.parts.find((p) => p.bp?.team)!;
    expect(part.bp!.kind).toBe("decide");

    // 共有の地図：近い設計図は同じ円に、2人ぶん
    const m = group.teamMap(t.as("a"));
    const t0 = m.themes.find((c) => c.members.length > 1)!;
    expect(t0.members).toEqual(expect.arrayContaining(["Aさん", "Bさん"]));
    const inT0 = m.nodes.filter((x) => x.theme === t0.id);
    expect(inT0.filter((x) => x.kind === "bp").length).toBe(2);
    // 点は円の中に置く
    for (const n of m.nodes) {
      const c = m.themes.find((x) => x.id === n.theme)!;
      expect(Math.hypot(n.x - c.cx, n.y - c.cy)).toBeLessThanOrEqual(c.r);
    }

    // はじめての人へ：ノートだけを番号つきで
    const path = group.newcomerPath(t.as("b"));
    expect(path.flatMap((x) => x.notes).map((x) => x.no)).toEqual([1]);

    // テスト：結果は本人の個人のデータにだけ入る
    const q = await group.startTeamQuiz(t.as("b"), null);
    const quiz = group.getTeamQuiz(t.as("b"), q.id);
    expect(quiz.items.length).toBe(1);
    const r = await group.answerTeamItem(t.as("b"), quiz.items[0]!.id, "週1回、30分");
    expect(r.verdict).not.toBeNull();
    expect(group.myTeamQuizzes(t.as("b")).length).toBe(1);
    expect(group.myTeamQuizzes(t.as("a")).length).toBe(0);
    expect(() => group.getTeamQuiz(t.as("a"), q.id)).toThrow();

    // 今週：数と一覧
    const w = group.teamWeek(t.as("a"));
    expect(w.counts).toMatchObject({ bp: 2, note: 1, gaps: 1, decisions: 2 });
  });
});
