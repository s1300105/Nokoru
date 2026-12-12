import { describe, expect, it } from "vitest";
import { repeatGroups } from "../src/analysis/repeats.js";
import { themeBrief } from "../src/analysis/themes.js";
import { readFileSync } from "node:fs";
import path from "node:path";
import { ROOT } from "../src/config.js";
import { advance, groupBySimilarity, jobView, stage, start, upload } from "../src/convs/bulk.js";
import { parseFile } from "../src/convs/parse.js";
import { importConv } from "../src/convs/importer.js";
import { parsePaste } from "../src/convs/parse.js";
import { readTurns } from "../src/convs/store.js";
import { chooseParent, hide, mapView, merge, moveNode, moveTheme, moveToTheme, recordImport, undo } from "../src/map.js";
import { BLUEPRINT, cleanBp, createNote, getNote, listNotes, saveNote, updateNote, type PartIn } from "../src/notes.js";
import { answerItem, getQuiz, listQuiz, noteFromItem, startQuiz } from "../src/quiz.js";
import { seal, unseal } from "../src/secret.js";
import { addKind, deleteKind, deleteTemplate, listKinds, listTemplates, restoreKind, restoreTemplate, updateKind, updateTemplate, saveTemplate } from "../src/templates.js";
import { importSample, setup } from "./helpers.js";

const part = (key: string, kind: string, text: string, i: number): PartIn => ({ key, kind, label: "", text, x: 40 + i * 380, y: 130, w: 320, fromConv: null });

describe("会話の本文は暗号化して保存する", () => {
  it("seal と unseal で元に戻り、保存された中身に元の文は見えない", async () => {
    const ctx = await setup();
    const b = seal("円高になると株は下がる？");
    expect(unseal(b)).toBe("円高になると株は下がる？");
    expect(b.toString("utf8")).not.toContain("円高");
    await ctx.backend.close();
  });

  it("取り込んだ会話の発言も、読み出すと元の文になる", async () => {
    const ctx = await setup();
    const r = await importConv(ctx, parsePaste("あなた：PERって何？\nChatGPT：株価収益率のことです。", ctx.today));
    expect(r.status).toBe("saved");
    const raw = (await ctx.db.prepare("SELECT body FROM turns WHERE conv_id = ?").all(r.id)) as { body: Buffer }[];
    expect(raw.every((t) => !Buffer.from(t.body).toString("utf8").includes("PER"))).toBe(true);
    expect((await readTurns(ctx.db, r.id)).map((t) => t.text)).toEqual(["PERって何？", "株価収益率のことです。"]);
    // 同じ会話は二重に取り込まない
    const again = await importConv(ctx, parsePaste("あなた：PERって何？\nChatGPT：株価収益率のことです。", ctx.today));
    expect(again).toMatchObject({ status: "duplicate", id: r.id });
    await ctx.backend.close();
  });
});

describe("地図", () => {
  it("取り込んだ会話がテーマの円の中に ○ として並び、直しは元に戻せる", async () => {
    const ctx = await setup();
    const ids = await importSample(ctx);
    const m = await mapView(ctx.db);
    expect(m.themes.map((t) => t.name).sort()).toEqual(["その他", "仕事", "家事", "日経株価", "運動"].sort());
    // 空の「その他」も円として出る
    expect(m.themes.find((t) => t.name === "その他")!.n).toBe(0);
    expect(m.counts).toMatchObject({ convs: 19, notes: 0 });
    for (const n of m.nodes) {
      const c = m.themes.find((t) => t.id === n.theme)!;
      expect(Math.hypot(n.x - c.cx, n.y - c.cy)).toBeLessThanOrEqual(c.r);
    }

    const a = `c${ids.get("円高と株価のきほん")}`;
    const b = `c${ids.get("円高と日経平均の関係")}`;
    const op1 = await merge(ctx.db, a, b);
    expect((await mapView(ctx.db)).nodes.some((n) => n.ref === a)).toBe(false);
    await undo(ctx.db, op1);
    expect((await mapView(ctx.db)).nodes.some((n) => n.ref === a)).toBe(true);

    const op2 = await hide(ctx.db, b);
    expect((await mapView(ctx.db)).counts.convs).toBe(18);
    await undo(ctx.db, op2);
    expect((await mapView(ctx.db)).counts.convs).toBe(19);

    const op3 = await chooseParent(ctx.db, b, a);
    expect((await mapView(ctx.db)).nodes.find((n) => n.ref === b)!.parent).toBe(a);
    await undo(ctx.db, op3);
    expect((await mapView(ctx.db)).nodes.find((n) => n.ref === b)!.parent).toBeNull();

    // 取り込みも取り消せる（会話ごと消える）
    const r = await importConv(ctx, parsePaste("あなた：新しい質問", ctx.today), { mask: true });
    const op4 = await recordImport(ctx.db, r.ref);
    await undo(ctx.db, op4);
    expect((await mapView(ctx.db)).nodes.some((n) => n.ref === r.ref)).toBe(false);
    await expect(undo(ctx.db, op4)).rejects.toThrow(/元に戻せる/);
    await ctx.backend.close();
  });

  it("点はテーマの円の中で動かせ、ほかのテーマへ移すのは元に戻せる", async () => {
    const ctx = await setup();
    await importSample(ctx);
    const m = await mapView(ctx.db);
    const pos = (v: Awaited<ReturnType<typeof mapView>>) => new Map(v.nodes.map((n) => [n.ref, [n.x, n.y, n.theme]]));
    const n = m.nodes[0]!;
    const c = m.themes.find((t) => t.id === n.theme)!;

    // 同じ円の中：落とした位置に止まり、ほかの点は動かない
    const tx = Math.round(c.cx + c.r * 0.3);
    await moveNode(ctx.db, n.ref, tx, c.cy);
    const m2 = await mapView(ctx.db);
    const want = pos(m);
    want.set(n.ref, [tx, c.cy, n.theme]);
    expect(pos(m2)).toEqual(want);
    await expect(moveNode(ctx.db, n.ref, c.cx + c.r * 2, c.cy)).rejects.toThrow(/円の中/);

    // ほかの円へ：テーマが変わり、元に戻すと前の位置に帰る
    const t2 = m2.themes.find((t) => t.id !== n.theme)!;
    const op = await moveToTheme(ctx.db, n.ref, t2.id, t2.cx, t2.cy);
    expect((await mapView(ctx.db)).nodes.find((v) => v.ref === n.ref)!.theme).toBe(t2.id);
    await undo(ctx.db, op);
    expect(pos(await mapView(ctx.db))).toEqual(pos(m2));
    await ctx.backend.close();
  });
});

describe("テーマの円を動かす", () => {
  it("円ごと動き、中の点もついてくる。ほかの円とは重ならず、ほかの円は動かない", async () => {
    const ctx = await setup();
    await importSample(ctx);
    const m = await mapView(ctx.db);
    const t = m.themes[0]!;
    const far = Math.round(Math.max(...m.themes.map((o) => Math.hypot(o.cx, o.cy) + o.r)) + t.r + 100);
    await moveTheme(ctx.db, t.id, far, 0);
    const m2 = await mapView(ctx.db);
    expect(m2.themes.find((o) => o.id === t.id)).toMatchObject({ cx: far, cy: 0 });
    for (const o of m.themes) if (o.id !== t.id) expect(m2.themes.find((x) => x.id === o.id)).toMatchObject({ cx: o.cx, cy: o.cy });
    for (const n of m.nodes.filter((v) => v.theme === t.id)) {
      const after = m2.nodes.find((v) => v.ref === n.ref)!;
      expect([after.x - n.x, after.y - n.y]).toEqual([far - t.cx, 0 - t.cy]);
    }
    // ほかの円に重なる位置へは置けない
    const other = m2.themes.find((o) => o.id !== t.id)!;
    await expect(moveTheme(ctx.db, t.id, other.cx + 5, other.cy)).rejects.toThrow(/重なります/);
    // 縁が触れていなければ、すきまが小さくても置ける
    // （いちばん右に動かした円 t のすぐ右へ、ほかの円を置く）
    const near = far + t.r + other.r + 6;
    await moveTheme(ctx.db, other.id, near, 0);
    expect((await mapView(ctx.db)).themes.find((o) => o.id === other.id)).toMatchObject({ cx: near, cy: 0 });
    // 円どうしは重ならない
    const m3 = await mapView(ctx.db);
    for (const a of m3.themes) for (const b of m3.themes) if (a.id < b.id) expect(Math.hypot(a.cx - b.cx, a.cy - b.cy)).toBeGreaterThanOrEqual(a.r + b.r);
    await ctx.backend.close();
  });
});

describe("ノート", () => {
  it("横に開いた会話とつながり、地図に ● として載り、探せる", async () => {
    const ctx = await setup();
    const ids = await importSample(ctx);
    const conv = ids.get("為替と日経平均")!;
    const id = await createNote(ctx.db, ctx.today, {
      title: "為替と株価の動き",
      sideConv: conv,
      parts: [part("p0", "sum", "為替と株価の動きには、あまり関係がないように見えた。", 0), part("p1", "q", "見ている期間が短いから？", 1)],
      links: [["p0", "p1"]],
    });
    const r = await saveNote(ctx, id);
    expect(r.ref).toBe(`n${id}`);
    expect(r.sources).toBe(1);
    const n = (await getNote(ctx.db, id))!;
    expect(n.status).toBe("saved");
    expect(n.sources.map((s) => s.id)).toEqual([conv]);
    const m = await mapView(ctx.db);
    expect(m.nodes.find((x) => x.ref === `n${id}`)?.kind).toBe("note");
    expect(m.sources).toContainEqual({ note: `n${id}`, conv: `c${conv}` });
    expect(m.counts.noted).toBe(1);
    expect((await listNotes(ctx.db, "期間が短い")).map((x) => x.id)).toEqual([id]);
    expect(await listNotes(ctx.db, "どこにもない言葉")).toEqual([]);
    await ctx.backend.close();
  });
});

describe("部品と雛形", () => {
  it("作った部品と雛形は直して削除でき、元に戻せる。最初からある雛形は直せず、消した部品を置いたノートは中身が残る", async () => {
    const ctx = await setup();
    const k = await addKind(ctx.db, "仮説", "pink");
    const id = await createNote(ctx.db, ctx.today, { title: "仮説のノート", parts: [{ ...part("p0", `u${k.id}`, "円高だと下がる？", 0), label: "仮説" }], links: [] });
    expect(k.shape).toBe("rect");
    expect(await updateKind(ctx.db, k.id, "見立て", "yellow", "diamond")).toEqual({ id: k.id, name: "見立て", swatch: "yellow", shape: "diamond" });
    expect((await addKind(ctx.db, "x", "pink", "star")).shape).toBe("rect");
    const gone = await deleteKind(ctx.db, k.id);
    expect((await listKinds(ctx.db)).map((x) => x.name)).toEqual(["x"]);
    expect(await restoreKind(ctx.db, gone)).toEqual({ id: k.id, name: "見立て", swatch: "yellow", shape: "diamond" });
    await deleteKind(ctx.db, k.id);
    const p0 = (await getNote(ctx.db, id))!.parts[0]!;
    expect([p0.label, p0.text]).toEqual(["仮説", "円高だと下がる？"]);
    await expect(updateKind(ctx.db, k.id, "x", "pink")).rejects.toThrow();

    const t = await saveTemplate(ctx.db, "私の型", [{ kind: "sum", x: 40, y: 130, w: 300, label: "まとめ" }], []);
    expect((await updateTemplate(ctx.db, t.id, "  新しい型 ")).name).toBe("新しい型");
    const moved = await updateTemplate(ctx.db, t.id, "新しい型", [{ kind: "q", x: 60, y: 200, w: 280 }, { kind: "sum", x: 400, y: 200, w: 280 }], [[0, 1]]);
    expect([moved.items.map((i) => i.kind), moved.links]).toEqual([["q", "sum"], [[0, 1]]]);
    await expect(updateTemplate(ctx.db, t.id, " ")).rejects.toThrow();
    await expect(updateTemplate(ctx.db, t.id, "空", [])).rejects.toThrow();
    await expect(updateTemplate(ctx.db, "b-kj", "x")).rejects.toThrow();
    await expect(deleteTemplate(ctx.db, "b-kj")).rejects.toThrow();
    const back = await restoreTemplate(ctx.db, await deleteTemplate(ctx.db, t.id));
    expect([back.id, back.name, back.items.map((i) => i.kind)]).toEqual([t.id, "新しい型", ["q", "sum"]]);
    await deleteTemplate(ctx.db, t.id);
    expect((await listTemplates(ctx.db)).some((x) => x.id === t.id)).toBe(false);
    await ctx.backend.close();
  });
});

describe("線の種類・囲み・大きさ", () => {
  it("ノートと雛形に、線の向き・点線・言葉と、囲みと部品の高さが残る", async () => {
    const ctx = await setup();
    const frame: PartIn = { key: "f", kind: "frame", label: "グループ", text: "", x: 20, y: 110, w: 700, h: 300, fromConv: null };
    const id = await createNote(ctx.db, ctx.today, {
      title: "線と囲み",
      parts: [frame, part("a", "basis", "根拠", 0), { ...part("b", "sum", "主張", 1), h: 160 }],
      links: [
        ["a", "b", { dir: ">", label: "だから" }],
        ["b", "f", { dir: "<>", dash: true }],
        ["a", "f", { dir: "x" as never, label: "" }],
        ["f", "a", { label: "あ".repeat(70) }],
      ],
    });
    const n = (await getNote(ctx.db, id))!;
    expect(n.parts.map((p) => [p.kind, p.h])).toEqual([["frame", 300], ["basis", 0], ["sum", 160]]);
    expect(n.links).toEqual([["a", "b", { dir: ">", label: "だから" }], ["b", "f", { dir: "<>", dash: true }], ["a", "f"], ["f", "a", { label: "あ".repeat(60) }]]);

    const t = await saveTemplate(ctx.db, "線の型", [{ kind: "frame", x: 20, y: 110, w: 700, h: 300, label: "グループ" }, { kind: "q", x: 60, y: 160, w: 200 }], [[1, 0, { dir: "<", label: "  とは " }]]);
    expect(t.items[0]).toEqual({ kind: "frame", x: 20, y: 110, w: 700, h: 300, label: "グループ" });
    expect(t.links).toEqual([[1, 0, { dir: "<", label: "とは" }]]);
    await ctx.backend.close();
  });
});

describe("分析", () => {
  it("聞き直しを見つけ、テーマの要点をまとめる", async () => {
    const ctx = await setup();
    const ids = await importSample(ctx);
    const groups = await repeatGroups(ctx.db);
    expect(groups.length).toBeGreaterThan(0);
    // 同じ会話の中での聞き直しは1回と数える
    for (const g of groups) expect(new Set(g.items.map((i) => i.convId)).size).toBeGreaterThanOrEqual(2);

    const old = await createNote(ctx.db, "2026-11-01", { title: "円高と株価のきほん", parts: [part("p0", "sum", "円高になると、日本の株は下がる。", 0)], links: [] });
    await saveNote({ ...ctx, today: "2026-11-01" }, old);
    const now = await createNote(ctx.db, ctx.today, {
      title: "円高の日",
      sideConv: ids.get("円高と日経平均の関係")!,
      parts: [part("p0", "sum", "1日の値動きは複数の要因で決まり、円高だけが原因とは言えない。", 0)],
      links: [],
    });
    await saveNote(ctx, now);

    const theme = (await mapView(ctx.db)).nodes.find((n) => n.ref === `n${now}`)!.theme;
    const brief = (await themeBrief(ctx.db, theme))!;
    expect(brief.count).toBe(2);
    expect(brief.secs.sum.map((i: { text: string }) => i.text)).toContain("1日の値動きは複数の要因で決まり、円高だけが原因とは言えない。");
    await ctx.backend.close();
  });
});

describe("テスト（本当に理解しているか）", () => {
  it("テーマで聞いたことから問いを作り、受け取った AI の返答を根拠に答えを確かめ、ノートにできる", async () => {
    const ctx = await setup();
    const ids = await importSample(ctx);
    const list = (await listQuiz(ctx)).themes;
    expect(list.length).toBeGreaterThan(0);
    const theme = (await mapView(ctx.db)).nodes.find((n) => n.ref === `c${ids.get("円高と日経平均の関係")}`)!.theme;
    expect(list.find((t) => t.id === theme)!.last).toBeNull();

    const { id } = await startQuiz(ctx, theme);
    const q = await getQuiz(ctx, id);
    expect(q.items.length).toBeGreaterThan(0);
    expect(q.items.length).toBeLessThanOrEqual(3);
    expect(q.items.every((i) => i.question.endsWith("？") && i.answer === null && i.asked.length > 0)).toBe(true);

    // 答えを確かめる：根拠の文は、出題の元にした会話の AI の返答に本当にある
    const it0 = q.items[0]!;
    const done = await answerItem(ctx, it0.id, "円高で輸出企業の利益が減るから");
    expect(["ok", "part", "no"]).toContain(done.verdict);
    for (const p of [...done.result!.missing, ...done.result!.wrong]) {
      const ai = (await readTurns(ctx.db, p.conv.id)).filter((t) => t.role === "ai").map((t) => t.text.replace(/\s/g, "")).join("");
      expect(ai).toContain(p.quote.replace(/[\s「」『』"“”]/g, ""));
    }
    // 「分からない」（空の答え）は、言えていないことになる
    if (q.items[1]) {
      const none = await answerItem(ctx, q.items[1].id, "");
      expect(none.verdict).toBe("no");
      expect(none.result!.said).toEqual([]);
    }
    expect((await listQuiz(ctx)).themes.find((t) => t.id === theme)!.last).toMatchObject({ id, done: q.items[1] ? 2 : 1 });

    // ノートにする：問い・自分の答え・足りないところの文。2 回押しても同じノート
    const n1 = await noteFromItem(ctx, it0.id);
    expect(await noteFromItem(ctx, it0.id)).toEqual(n1);
    const note = (await getNote(ctx.db, n1.id))!;
    expect(note.title).toBe(it0.question);
    expect(note.parts.find((p) => p.kind === "q")!.text).toBe(it0.question);
    expect(note.parts.find((p) => p.kind === "sum")!.text).toBe("円高で輸出企業の利益が減るから");
    expect(note.parts.filter((p) => p.kind === "none").length).toBe(done.result!.missing.length + done.result!.wrong.length);
    await ctx.backend.close();
  });

  it("AI が会話にない文を根拠にしたら、その点は出さない", async () => {
    const ctx = await setup();
    const ids = await importSample(ctx);
    const theme = (await mapView(ctx.db)).nodes.find((n) => n.ref === `c${ids.get("円高と日経平均の関係")}`)!.theme;
    const { id } = await startQuiz(ctx, theme);
    const item = (await getQuiz(ctx, id)).items[0]!;
    const src = ((await ctx.db.prepare("SELECT convs FROM quiz_items WHERE id = ?").get(item.id)) as { convs: string }).convs;
    const conv = (JSON.parse(src) as number[])[0]!;
    const real = (await readTurns(ctx.db, conv)).find((t) => t.role === "ai")!.text.split("。")[0]! + "。";
    const fake = {
      ...ctx,
      llm: {
        ...ctx.llm,
        run: async () => ({
          verdict: "part",
          said: ["言えている"],
          missing: [
            { point: "本当にある", src: conv, quote: real },
            { point: "作り話", src: conv, quote: "会話のどこにも書いていない文です。" },
          ],
          wrong: [],
          before: { note: 9999, quote: "ないノート", point: "x" },
        }),
      } as typeof ctx.llm,
    };
    const r = await answerItem(fake, item.id, "答え");
    expect(r.result!.missing.map((m) => m.point)).toEqual(["本当にある"]);
    expect(r.result!.before).toBeNull();
    await ctx.backend.close();
  });
});

describe("はじめての取り込みのテーマ分け", () => {
  it("近さの平均で、似たものどうしだけをまとめる", () => {
    const v = (...xs: number[]) => {
      const a = Float32Array.from(xs);
      const n = Math.hypot(...xs);
      return a.map((x) => x / n);
    };
    const vs = [v(1, 0.1, 0), v(1, 0.15, 0), v(0.95, 0.2, 0), v(0, 1, 0.1), v(0.1, 1, 0), v(0, 0, 1)];
    const g = groupBySimilarity(vs, 0.9)
      .map((c) => c.sort())
      .sort((a, b) => a[0]! - b[0]!);
    expect(g).toEqual([[0, 1, 2], [3, 4], [5]]);
    expect(groupBySimilarity([], 0.9)).toEqual([]);
  });
});

describe("前に作った問いの設計図のノート", () => {
  it("ふつうのノートとして開いて保存でき、部品の印は残る", async () => {
    const ctx = await setup();
    const id = await createNote(ctx.db, ctx.today, {
      title: "円高はなぜ株価に効く？",
      template: BLUEPRINT,
      parts: [{ ...part("g1", "gap", "円の値打ちが上がると何が起きる？", 0), bp: { state: "gap", need: "円の値打ちが上がると何が起きる？" } }],
      links: [],
    });
    await saveNote(ctx, id);
    const n = (await getNote(ctx.db, id))!;
    expect(n.status).toBe("saved");
    expect(n.parts[0]!.bp).toEqual({ state: "gap", need: "円の値打ちが上がると何が起きる？" });
    await ctx.backend.close();
  });

  it("おかしな設計図の情報は捨てる", () => {
    expect(cleanBp(null)).toBeUndefined();
    expect(cleanBp({ state: "x" })).toBeUndefined();
    expect(cleanBp({ state: "gap", no: -1, ask: "  a  b " })).toEqual({ state: "gap", ask: "a b" });
    expect(cleanBp({ state: "known", src: { note: "x", key: "p0" } })).toEqual({ state: "known" });
    expect(cleanBp({ state: "gap", fill: { quote: "", conv: { id: 1 } } })).toEqual({ state: "gap" });
    expect(cleanBp({ state: "gap", note: "x", fill: { quote: "q", conv: { id: 2, title: "t", day: "2026-12-01" } } })).toEqual({ state: "gap", fill: { quote: "q", conv: { id: 2, title: "t", day: "2026-12-01" } } });
  });
});

describe("はじめての取り込み（少しずつ）", () => {
  it("1回に少しずつ置き、何回かに分けて最後まで進む。同時に呼ばれても二重には置かない", async () => {
    const ctx = await setup();
    const parsed = parseFile("conversations.json", readFileSync(path.join(ROOT, "public", "samples", "chatgpt-export.json")), ctx.today);
    const { id } = await upload(ctx.db, null, parsed.source, parsed.convs);
    const job = (await stage(ctx, id))!;
    await start(ctx, id, { keys: job.themes.map((t) => t.key), period: "all", mask: true });
    let calls = 0;
    for (; calls < 50; calls++) {
      // 時間を 0 にすると、1回に 1 組（3件）だけ置く
      await Promise.all([advance(ctx, id, 0), advance(ctx, id, 0)]);
      if ((await jobView(ctx.db, id))!.status !== "running") break;
    }
    const v = (await jobView(ctx.db, id))!;
    expect(v.status).toBe("done");
    expect(calls).toBeGreaterThanOrEqual(Math.ceil(parsed.convs.length / 3) - 1);
    expect(v.result.placed).toBe(parsed.convs.length);
    expect(((await ctx.db.prepare("SELECT COUNT(*) n FROM convs").get()) as { n: number }).n).toBe(parsed.convs.length);
    await ctx.backend.close();
  });
});
