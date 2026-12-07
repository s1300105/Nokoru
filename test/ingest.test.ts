import { describe, expect, it } from "vitest";
import { buildBrief, briefOptions } from "../src/repo/brief.js";
import { getDay, getNode } from "../src/repo/read.js";
import { addPart, autoPlace, createEdge, placePart, rejectEdge, reverseEdge, setEdgeType, setOwnSummary, toggleStar } from "../src/repo/write.js";
import { all, freshDb, ingestSample, one } from "./helpers.js";

const D1 = "2026-12-01";
const D2 = "2026-12-02";
const D3 = "2026-12-03";
const nodeId = (db: any, title: string) => one(db, `SELECT id FROM nodes WHERE title = ?`, title).id as number;

describe("取り込みと統合", () => {
  it("会話を部品に切り出し、新しいノードの枠に入れる", async () => {
    const db = freshDb();
    const r = await ingestSample(db, "01-sqlite", D1);
    expect(r.status).toBe("saved");
    expect(all(db, `SELECT name FROM mountains`)).toEqual([{ name: "データベース" }]);
    expect(all(db, `SELECT kind, title FROM nodes ORDER BY id`)).toEqual([
      { kind: "判断", title: "メモアプリのDBにSQLiteを使うか" },
      { kind: "概念", title: "SQLiteのWALモード" },
    ]);
    // 対象（星・聞き直し）がないので、AI の組み方のまま枠に入る
    expect(one(db, `SELECT COUNT(*) AS c FROM parts WHERE placed_by = 'ai' AND node_id = ai_node_id AND slot = ai_slot`).c).toBe(10);
    expect(one(db, `SELECT real_question, shift FROM conversations`).shift).toContain("SQLiteで十分");
    expect(all(db, `SELECT slot FROM next_questions ORDER BY slot`).map((r) => r.slot)).toEqual(["diff", "example", "limits"]);
    expect(all(db, `SELECT type, status FROM edges`)).toEqual([{ type: "前提", status: "proposed" }]);
    // 原文はどこにも残らない
    const dump = JSON.stringify(all(db, `SELECT * FROM conversations`));
    expect(dump).not.toContain("メッセージを入力");
  });

  it("同じ日に同じ会話を貼り直しても、聞き直しにせず保存もしない", async () => {
    const db = freshDb();
    await ingestSample(db, "01-sqlite", D1);
    const r = await ingestSample(db, "01-sqlite", D1);
    expect(r.status).toBe("duplicate");
    expect(one(db, `SELECT COUNT(*) AS c FROM conversations`).c).toBe(1);
    expect(one(db, `SELECT COUNT(*) AS c FROM reasks`).c).toBe(0);
  });

  it("別の日に聞き直すと記録し、そのノードは自分で組む対象になって部品が未整理に入る", async () => {
    const db = freshDb();
    await ingestSample(db, "01-sqlite", D1);
    await ingestSample(db, "02-wal-again", D2);
    const wal = nodeId(db, "SQLiteのWALモード");
    expect(all(db, `SELECT node_id, slot, on_date FROM reasks`)).toEqual([{ node_id: wal, slot: "what", on_date: D2 }]);
    const node = getNode(db, wal)!;
    expect(node.isTarget).toBe(true);
    // 前の日に AI が置いた3つと、今日の2つが未整理に
    expect(node.kit).toHaveLength(5);
    expect(node.slots.every((s) => s.parts.length === 0)).toBe(true);
    // 埋まった枠の「次に聞く質問」は消える
    expect(all(db, `SELECT slot FROM next_questions WHERE node_id = ?`, wal).map((r) => r.slot).sort()).toEqual(["diff", "example"]);
    // 新しいノード（チェックポイント）は対象ではないので枠に入る
    const cp = getNode(db, nodeId(db, "WALのチェックポイント"))!;
    expect(cp.kit).toHaveLength(0);
    expect(cp.slots.find((s) => s.id === "how")!.parts[0].unverified).toBe(true);

    const day = getDay(db, D2);
    const walDay = day[0].nodes.find((n) => n.id === wal)!;
    expect(walDay.becameTarget).toBe(true);
    expect(walDay.reasks).toEqual([{ slotLabel: "何か", question: "SQLiteのWALモードって何だったっけ？", firstOn: D1 }]);
    expect(walDay.kitAdded).toHaveLength(2);
  });

  it("既存の部品を更新する部品は「変わった」として残る", async () => {
    const db = freshDb();
    await ingestSample(db, "03-yen", D2);
    await ingestSample(db, "04-rates", D3);
    const fx = getNode(db, nodeId(db, "外貨預金を始めるか"))!;
    const concl = fx.slots.find((s) => s.id === "concl")!.parts;
    expect(concl.map((p) => [p.text, p.supersededBy])).toEqual([
      ["少額だけ外貨で持っておく", "少額を何回かに分けて、手数料の安いネット銀行で外貨にする"],
      ["少額を何回かに分けて、手数料の安いネット銀行で外貨にする", null],
    ]);
    const day = getDay(db, D3)[0];
    expect(day.nodes.find((n) => n.id === fx.id)!.changed).toEqual([
      { slotLabel: "結論", before: "少額だけ外貨で持っておく", after: "少額を何回かに分けて、手数料の安いネット銀行で外貨にする" },
    ]);
    // 既存の山「経済」に入る
    expect(all(db, `SELECT name FROM mountains`)).toEqual([{ name: "経済" }]);
  });

  it("位置は作ったときに決まり、あとの取り込みで動かない", async () => {
    const db = freshDb();
    await ingestSample(db, "01-sqlite", D1);
    const before = all(db, `SELECT id, x, y FROM nodes ORDER BY id`);
    await ingestSample(db, "03-yen", D2);
    await ingestSample(db, "02-wal-again", D2);
    expect(all(db, `SELECT id, x, y FROM nodes WHERE id IN (1, 2) ORDER BY id`)).toEqual(before);
    const pos = all(db, `SELECT x || ',' || y AS p FROM nodes`).map((r) => r.p);
    expect(new Set(pos).size).toBe(pos.length);
  });
});

describe("自分で整理する", () => {
  async function setup() {
    const db = freshDb();
    await ingestSample(db, "01-sqlite", D1);
    await ingestSample(db, "02-wal-again", D2);
    return { db, wal: nodeId(db, "SQLiteのWALモード"), dbNode: nodeId(db, "メモアプリのDBにSQLiteを使うか") };
  }

  it("置く：本人が置いた結果を AI の組み方と比べる", async () => {
    const { db, wal } = await setup();
    const kit = getNode(db, wal)!.kit;
    const what = kit.find((p) => p.aiSlot === "what")!;
    const how = kit.find((p) => p.aiSlot === "how")!;
    placePart(db, what.id, { nodeId: wal, slot: "what" }, D2);
    placePart(db, how.id, { nodeId: wal, slot: "example" }, D2);
    const node = getNode(db, wal)!;
    expect(node.kit).toHaveLength(3);
    expect(node.diff.same).toBe(1);
    expect(node.diff.differ.map((d) => [d.part.id, d.aiSlotLabel, d.userSlotLabel])).toEqual([[how.id, "なぜ、どう働くか", "例"]]);
    expect(all(db, `SELECT kind FROM events WHERE kind = 'place'`)).toHaveLength(2);
    const ev = JSON.parse(one(db, `SELECT detail FROM events WHERE part_id = ?`, how.id).detail);
    expect(ev).toEqual({ from: null, to: { node: wal, slot: "example" }, ai: { node: wal, slot: "how" } });

    // 未整理に戻す
    placePart(db, how.id, null, D2);
    expect(getNode(db, wal)!.kit).toHaveLength(4);
  });

  it("おまかせ：残りを AI の組み方のまま置く", async () => {
    const { db, wal } = await setup();
    expect(autoPlace(db, wal, D2)).toBe(5);
    const node = getNode(db, wal)!;
    expect(node.kit).toHaveLength(0);
    expect(node.slots.find((s) => s.id === "limits")!.parts).toHaveLength(2);
  });

  it("星を付けると対象になり、AI が置いた部品が未整理に戻る", async () => {
    const { db, dbNode } = await setup();
    const r = toggleStar(db, dbNode, D2);
    expect(r).toEqual({ starred: true, moved: 7 });
    expect(getNode(db, dbNode)!.kit).toHaveLength(7);
    // 外しても、置き場所は戻さない（おまかせで戻せる）
    expect(toggleStar(db, dbNode, D2)).toEqual({ starred: false, moved: 0 });
    expect(getNode(db, dbNode)!.kit).toHaveLength(7);
  });

  it("一言でまとめる、部品を書き足す", async () => {
    const { db, wal } = await setup();
    expect(setOwnSummary(db, wal, "  書き込みを別ファイルに  逃がして、読む側を止めない仕組み ", D2)).toBe(
      "書き込みを別ファイルに 逃がして、読む側を止めない仕組み",
    );
    addPart(db, wal, "example", "メモアプリで、保存中も一覧を表示できる", D2);
    const node = getNode(db, wal)!;
    const ex = node.slots.find((s) => s.id === "example")!;
    expect(ex.parts[0]).toMatchObject({ source: "self", placedBy: "user" });
    expect(ex.nextQuestion).toBeNull();
    expect(() => setOwnSummary(db, wal, "あ".repeat(81), D2)).toThrow(/80字/);
  });

  it("つなぐ：候補を1タップで確かめ、付け替え、向きを逆にし、断った線は出し直さない", async () => {
    const { db, wal, dbNode } = await setup();
    const edges = all(db, `SELECT id, a_id, b_id FROM edges ORDER BY id`);
    expect(edges).toHaveLength(2);
    setEdgeType(db, edges[0].id, "対比", D2);
    expect(one(db, `SELECT type, status, ai_type FROM edges WHERE id = ?`, edges[0].id)).toEqual({
      type: "対比",
      status: "confirmed",
      ai_type: "前提",
    });
    reverseEdge(db, edges[0].id, D2);
    expect(one(db, `SELECT a_id, b_id FROM edges WHERE id = ?`, edges[0].id)).toEqual({ a_id: edges[0].b_id, b_id: edges[0].a_id });
    rejectEdge(db, edges[1].id, D2);
    expect(getNode(db, wal)!.edges.map((e) => e.id)).toEqual([edges[0].id]);
    // 同じ会話を別の日に貼っても、断った線は候補に戻らない
    await ingestSample(db, "02-wal-again", D3);
    expect(one(db, `SELECT COUNT(*) AS c FROM edges WHERE status = 'proposed'`).c).toBe(0);
    // 本人が線を引く
    const cp = nodeId(db, "WALのチェックポイント");
    createEdge(db, cp, dbNode, "具体例", D3);
    expect(getNode(db, dbNode)!.edges.find((e) => e.otherId === cp)).toMatchObject({ type: "具体例", direction: "in", status: "confirmed" });
    expect(all(db, `SELECT kind FROM events WHERE kind LIKE 'edge_%' ORDER BY id`).map((r) => r.kind)).toEqual([
      "edge_confirm",
      "edge_reverse",
      "edge_reject",
      "edge_create",
    ]);
  });
});

describe("実演用の見本（05-sync）", () => {
  it("試しのデータのあとに貼ると、新しいノード・聞き直し・書き換え・線の候補がそろって出る", async () => {
    const db = freshDb();
    await ingestSample(db, "01-sqlite", "2026-10-24");
    await ingestSample(db, "03-yen", "2026-11-24");
    await ingestSample(db, "02-wal-again", "2026-12-06");
    await ingestSample(db, "04-rates", "2026-12-07");
    const r = await ingestSample(db, "05-sync", "2026-12-07");
    expect(r.status).toBe("saved");
    const conv = getDay(db, "2026-12-07").find((c) => c.title === "スマホとの同期をどうするか")!;
    const dbNode = conv.nodes.find((n) => n.title === "メモアプリのDBにSQLiteを使うか")!;
    const sync = conv.nodes.find((n) => n.title === "差分同期")!;
    expect(sync.isNew).toBe(true);
    expect(sync.added).toHaveLength(4);
    expect(sync.empty.map((e) => [e.slotLabel, e.question])).toEqual([["例", "差分同期を使っている身近なアプリには、どんなものがある？"]]);
    // 44日前に聞いたことをまた聞いたので、DB の判断は自分で組む対象になり、部品は未整理に入る
    expect(dbNode.reasks).toEqual([{ slotLabel: "反する理由", question: "SQLiteって同時に書き込めるのは1つだけなんだっけ？", firstOn: "2026-10-24" }]);
    expect(dbNode.becameTarget).toBe(true);
    expect(dbNode.kitAdded.some((p) => p.unverified)).toBe(true);
    expect(dbNode.changed).toEqual([
      { slotLabel: "結論", before: "SQLiteにして、WALモードを使う", after: "SQLiteは端末ごとに持ち、差分同期でつなぐ（WALモードはそのまま使う）" },
    ]);
    expect(sync.links.map((l) => [l.otherTitle, l.type])).toEqual([
      ["メモアプリのDBにSQLiteを使うか", "前提"],
      ["SQLiteのWALモード", "同じ考え方"],
    ]);
    // 同じ日にもう一度貼っても増えない
    expect((await ingestSample(db, "05-sync", "2026-12-07")).status).toBe("duplicate");
  });
});

describe("前提文", () => {
  it("未確認は「確かめてほしい点」へ、反する理由と確かめ済みの関係を添える", async () => {
    const db = freshDb();
    await ingestSample(db, "01-sqlite", D1);
    await ingestSample(db, "02-wal-again", D2);
    const dbNode = nodeId(db, "メモアプリのDBにSQLiteを使うか");
    const wal = nodeId(db, "SQLiteのWALモード");
    setOwnSummary(db, dbNode, "個人用ならSQLiteで足りる", D2);
    const edge = one(db, `SELECT id FROM edges WHERE (a_id = ? AND b_id = ?)`, wal, dbNode);
    setEdgeType(db, edge.id, "前提", D2);

    const opts = briefOptions(db, dbNode)!;
    expect(opts.sections).toContain("decision");
    expect(opts.related).toEqual([{ id: wal, title: "SQLiteのWALモード", phrase: "前提になる話", checked: true }]);

    const text = buildBrief(db, dbNode, { sections: opts.sections, related: [wal] })!;
    expect(text).toContain("■ 私のまとめ\n個人用ならSQLiteで足りる");
    expect(text).toMatch(/■ 過去の判断と理由\n- 結論：SQLiteにして、WALモードを使う/);
    expect(text).toContain("- 見直す条件：複数人で使うWebサービスにするなら");
    // 未確認の主張は前提にせず、確かめてほしい点へ
    expect(text).toContain("■ 確かめてほしい点（出典を確かめていない主張です。前提にしないでください）\n- SQLiteは同時に書き込めるのが1つの接続だけ");
    expect(text.split("■ 確かめてほしい点")[0]).not.toContain("1つの接続だけ");
    expect(text).toContain("- 「SQLiteのWALモード」（前提になる話）：変更をまずWALファイルに書き");
    // 出す範囲は本人が決める
    const small = buildBrief(db, dbNode, { sections: ["known"], related: [] })!;
    expect(small).not.toContain("■ お願い");
    expect(small).not.toContain("■ 関係すること");
  });

  it("自分で組む前の部品は、AIの枠の名前を付けずに出す", async () => {
    const db = freshDb();
    await ingestSample(db, "01-sqlite", D1);
    await ingestSample(db, "02-wal-again", D2); // 聞き直したので WAL の部品は未整理に入る
    const wal = nodeId(db, "SQLiteのWALモード");
    expect(getNode(db, wal)!.kit.length).toBeGreaterThan(0);
    const text = buildBrief(db, wal, { sections: ["known", "open"], related: [] })!;
    expect(text).toContain("■ これまでに分かったこと\n- 変更をまずWALファイルに書き");
    expect(text).not.toContain("何か：");
    // 未整理の部品が入りそうな枠は「まだ聞いていないこと」に出さない
    expect(text).not.toMatch(/■ まだ聞いていないこと[\s\S]*- 何か：/);
  });
});
