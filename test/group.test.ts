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
  const as = (me: string): group.GCtx => ({ g, pid: 1, me, llm: base.llm, today: base.today, personal });
  const ctx = (me: string) => ({ db: personal(me), llm: base.llm, today: base.today });
  return { as, ctx, personal };
}

describe("グループ", () => {
  it("出すと、ほかの人の近いものが見つかり、まとめる人のノートが答えになる", async () => {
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
    const flat = async (m: string) => (await group.shelf(t.as(m))).flatMap((c) => c.items);

    // 出し直しても増えない
    await group.share(t.as("a"), "conv", a.id, { memo: "合ってる？", unsure: true });
    expect((await flat("c")).length).toBe(2);

    // C さんがまとめる → 自分のノートに下書き → 保存するとチームに出て、答えになる
    expect(() => group.writeFor(t.as("c"), sa.id)).toThrow();
    group.take(t.as("c"), sa.id, true);
    expect(() => group.take(t.as("b"), sa.id, true)).toThrow(/Cさん/);
    const { id: nid } = group.writeFor(t.as("c"), sa.id);
    const n = getNote(t.personal("c"), nid)!;
    expect(n.teamFor).toBe(`p1/item:${sa.id}`);
    expect(group.projectOfTeamFor(n.teamFor!)).toBe(1);
    expect(n.parts.find((p) => p.kind === "none")!.label).toBe("Aさんが聞いたこと");
    // まとめが空のうちは出さない
    expect(await group.shareTeamNote(t.as("c"), nid)).toEqual({ shared: false, project: 1, need: "まとめ" });
    updateNote(t.personal("c"), nid, { ...n, parts: n.parts.map((p) => (p.kind === "sum" ? { ...p, text: "円高は輸出企業に逆風。でも日経平均は下がるとは限らない。" } : p)) });
    await saveNote(t.ctx("c"), nid);
    const r = await group.shareTeamNote(t.as("c"), nid);
    expect(r).toMatchObject({ shared: true });
    const row = (await flat("a")).find((x) => x.id === sa.id)!;
    expect(row).toMatchObject({ taker: "Cさん", answer: { by: "Cさん" } });
    // 棚はカテゴリごと：近い3つは1つのカテゴリに、新しい順（まとめたノートが上）
    const cats = await group.shelf(t.as("a"));
    expect(cats.length).toBe(1);
    expect(cats[0]!.items.map((x) => x.kind)).toEqual(["note", "conv", "conv"]);
    expect(cats[0]!.items[1]!.id).toBe(sb.id);
  });

  it("チームの ？：近い ？ をまとめ、調べた人のノートで全員の設計図が埋まる", async () => {
    const t = team();
    const ba = await makeBlueprint(t.ctx("a"), "新しい家計簿アプリを作りたい", true);
    const bb = await makeBlueprint(t.ctx("b"), "新しい家計簿アプリを作りたい", true);
    await group.share(t.as("a"), "note", ba.id);
    await group.share(t.as("b"), "note", bb.id);
    expect((await group.shelf(t.as("a"))).flatMap((c) => c.items.map((x) => x.kind))).toEqual(["bp", "bp"]);
    const gcats = await group.teamGaps(t.as("c"));
    // 設計図のカテゴリ（近い2つの設計図は1つ）
    expect(gcats.length).toBe(1);
    const gaps = gcats.flatMap((c) => c.items);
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
    const after = (await group.teamGaps(t.as("a"))).flatMap((c) => c.items);
    expect(after.find((x) => x.ref === g0.ref)!.answer).toMatchObject({ by: "Cさん" });
  });
});

describe("グループ：決めること・地図・テスト", () => {
  it("チームで決めることが埋まると、出した人の設計図に入る。地図・テスト", async () => {
    const t = team();
    const ba = await makeBlueprint(t.ctx("a"), "チームの勉強会の進め方を決めたい", true);
    const bb = await makeBlueprint(t.ctx("b"), "チームの勉強会のやり方を決めたい", true);
    await group.share(t.as("a"), "note", ba.id);
    await group.share(t.as("b"), "note", bb.id);
    const gaps = (await group.teamGaps(t.as("c"))).flatMap((c) => c.items);
    const dec = gaps.find((g) => g.kind === "decide" && g.count === 2)!;
    expect(dec).toBeTruthy();
    await group.claimGap(t.as("c"), dec.ref, true);
    const { id: nid } = await group.writeGap(t.as("c"), dec.ref);
    const n = getNote(t.personal("c"), nid)!;
    updateNote(t.personal("c"), nid, { ...n, parts: n.parts.map((p) => (p.kind === "sum" ? { ...p, text: "週1回、30分で回す。" } : p)) });
    await group.shareTeamNote(t.as("c"), nid);

    // 2人の設計図それぞれに C さんのまとめが入り、「決めること」の印が残る
    for (const [m, id] of [["a", ba.id], ["b", bb.id]] as const) {
      const part = getNote(t.personal(m), id)!.parts.find((p) => p.bp?.team)!;
      expect(part).toMatchObject({ text: "週1回、30分で回す。", bp: { kind: "decide", state: "known", team: { by: "Cさん" } } });
    }
    // 共有の棚から開く写しにも、埋まった中身が出る
    const shared = group.itemDetail(t.as("c"), Number(dec.ref.split(":")[0])).body as { parts: { text: string; bp?: { state: string } }[] };
    expect(shared.parts.find((p) => p.text === "週1回、30分で回す。")?.bp?.state).toBe("known");

    // 共有の地図：設計図は出さず、聞いたこととノートだけ
    const m = group.teamMap(t.as("a"));
    expect(m.nodes.map((x) => [x.kind, x.by])).toEqual([["note", "Cさん"]]);
    // 点は円の中に置く
    for (const n of m.nodes) {
      const c = m.themes.find((x) => x.id === n.theme)!;
      expect(Math.hypot(n.x - c.cx, n.y - c.cy)).toBeLessThanOrEqual(c.r);
    }

    // テスト：結果は本人の個人のデータにだけ入る
    const q = await group.startTeamQuiz(t.as("b"), [Number(m.nodes[0]!.ref.slice(1))]);
    const quiz = group.getTeamQuiz(t.as("b"), q.id);
    expect(quiz.items.length).toBe(1);
    const r = await group.answerTeamItem(t.as("b"), quiz.items[0]!.id, "週1回、30分");
    expect(r.verdict).not.toBeNull();
    expect(() => group.getTeamQuiz(t.as("a"), q.id)).toThrow();
  });
});

describe("グループ：補足・反対・質問と、個人とつなぐ", () => {
  it("ほかの人が出したものにつなぐと、中身・棚・地図・自分あてに出る", async () => {
    const t = team();
    const a = await importConv(t.ctx("a"), parsePaste("あなた：円高になると日経平均はどうなる？\nChatGPT：円高になると輸出企業の利益が減るので、日経平均は下がることが多いです。", "2026-12-01"));
    const b = await importConv(t.ctx("b"), parsePaste("あなた：円高でも株が上がるのはなぜ？\nChatGPT：金利や海外の景気など、ほかの理由で上がることがあります。", "2026-12-02"));
    const sa = await group.share(t.as("a"), "conv", a.id, {});
    const sb = await group.share(t.as("b"), "conv", b.id, {});

    // 自分が出したものにはつけられない。出したものから選んでつなぐ
    expect(() => group.relate(t.as("a"), sa.id, sa.id, "add")).toThrow();
    expect(() => group.relate(t.as("b"), sb.id, sa.id, "nope")).toThrow();
    expect(group.relCandidates(t.as("b"), sa.id).map((x) => x.id)).toEqual([sb.id]);
    group.relate(t.as("b"), sb.id, sa.id, "against");
    expect(group.relCandidates(t.as("b"), sa.id)).toEqual([]);
    const d = group.itemDetail(t.as("a"), sa.id);
    expect(d.links).toMatchObject([{ dir: "in", kind: "against", mine: false, item: { id: sb.id, by: "Bさん" } }]);
    expect(d.rels).toEqual({ add: 0, against: 1, ask: 0 });
    expect(group.itemDetail(t.as("b"), sb.id).links).toMatchObject([{ dir: "out", kind: "against", mine: true }]);
    expect(group.teamMap(t.as("a")).rels).toContainEqual({ a: `g${sb.id}`, b: `g${sa.id}`, kind: "against" });

    // 新しく書く：保存するとチームに出て、つながる
    const { id: nid } = group.writeRel(t.as("c"), sa.id, "ask");
    const n = getNote(t.personal("c"), nid)!;
    expect(n.teamFor).toBe(`p1/rel:ask:${sa.id}`);
    expect(await group.shareTeamNote(t.as("c"), nid)).toEqual({ shared: false, project: 1, need: "中身" });
    updateNote(t.personal("c"), nid, { ...n, parts: n.parts.map((p) => (p.key === "s" ? { ...p, text: "どのくらいの円高で下がるの？" } : p)) });
    expect(await group.shareTeamNote(t.as("c"), nid)).toMatchObject({ shared: true });
    expect(group.itemDetail(t.as("a"), sa.id).rels).toEqual({ add: 0, against: 1, ask: 1 });

    // 外せるのは、つないだ人だけ
    const rel = group.itemDetail(t.as("a"), sa.id).links.find((l) => l.kind === "against")!;
    expect(() => group.unrelate(t.as("a"), rel.id)).toThrow();

    // 個人とつなぐ：出した印と、自分あて
    group.take(t.as("c"), sa.id, true);
    expect(group.myShares(t.as("a"), "P")).toMatchObject([{ kind: "conv", src: a.id, item: sa.id, project: 1, answeredBy: null, rels: { against: 1, ask: 1 } }]);
    const ev = group.forMe(t.as("a"), "P").map((e) => `${e.who}${e.text}`);
    expect(ev).toEqual(expect.arrayContaining([expect.stringContaining("Cさん「"), expect.stringContaining("反対をつけました"), expect.stringContaining("質問をつけました")]));
    expect(group.forMe(t.as("b"), "P")).toEqual([]);
    group.unrelate(t.as("b"), rel.id);
    expect(group.itemDetail(t.as("a"), sa.id).rels.against).toBe(0);
    // 新しく書いたノートのつながりを外すと、保存し直しても戻らない
    const ask = group.itemDetail(t.as("a"), sa.id).links.find((l) => l.kind === "ask")!;
    group.unrelate(t.as("c"), ask.id);
    expect(await group.shareTeamNote(t.as("c"), nid)).toBeNull();
    expect(group.itemDetail(t.as("a"), sa.id).rels.ask).toBe(0);
    expect(() => group.relate(t.as("b"), sb.id, sa.id, "constructor")).toThrow();
  });
});

describe("グループ：書いて出す", () => {
  it("白紙のノートを作り、何か書いて保存すると、そのプロジェクトに出る", async () => {
    const t = team();
    const { id } = group.writeNew(t.as("b"));
    const n = getNote(t.personal("b"), id)!;
    expect(n.teamFor).toBe("p1/new");
    expect(await group.shareTeamNote(t.as("b"), id)).toEqual({ shared: false, project: 1, need: "中身" });
    updateNote(t.personal("b"), id, { ...n, title: "勉強会のテーマ案", parts: n.parts.map((p) => ({ ...p, text: "次回は為替を取り上げたい。" })) });
    const r = await group.shareTeamNote(t.as("b"), id);
    expect(r).toMatchObject({ shared: true, project: 1 });
    const d = group.itemDetail(t.as("a"), r!.item!);
    expect(d).toMatchObject({ kind: "note", by: "Bさん", title: "勉強会のテーマ案", answers: null });
    // 保存し直すと、同じ写しが新しくなる（二重に出ない）
    expect((await group.shareTeamNote(t.as("b"), id))!.item).toBe(r!.item);
  });

  it("何も書かずに離れた下書きは消える（書いたもの・保存したものは消えない）", async () => {
    const t = team();
    const db = t.personal("b");
    const drafts = () => (db.prepare("SELECT COUNT(*) n FROM notes WHERE team_for != ''").get() as { n: number }).n;
    const { id: a } = group.writeNew(t.as("b"));
    expect(group.dropEmptyDraft(db, a)).toBe(true);
    expect(getNote(db, a)).toBeNull();
    // 閉じたまま残ったものは、次に作るときに消える
    group.writeNew(t.as("b"));
    group.writeNew(t.as("b"));
    expect(drafts()).toBe(1);
    // 書いてあれば残す
    const { id: c } = group.writeNew(t.as("b"));
    const n = getNote(db, c)!;
    updateNote(db, c, { ...n, parts: n.parts.map((p) => ({ ...p, text: "メモ" })) });
    expect(group.dropEmptyDraft(db, c)).toBe(false);
    // 補足・反対・質問の「新しく書く」も、写しと題だけなら消える
    const conv = await importConv(t.ctx("a"), parsePaste("あなた：円安で物価は上がる？\nChatGPT：輸入品が値上がりしやすくなります。", "2026-12-01"));
    const sa = await group.share(t.as("a"), "conv", conv.id, {});
    const { id: r } = group.writeRel(t.as("b"), sa.id, "add");
    expect(group.dropEmptyDraft(db, r)).toBe(true);
  });
});
