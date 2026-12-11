import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { runCell } from "../src/analysis/compare.js";
import { repeatGroups } from "../src/analysis/repeats.js";
import { themeBrief } from "../src/analysis/themes.js";
import { groupBySimilarity } from "../src/convs/bulk.js";
import { importConv } from "../src/convs/importer.js";
import { parsePaste } from "../src/convs/parse.js";
import { readTurns } from "../src/convs/store.js";
import { chooseParent, hide, mapView, merge, moveNode, moveTheme, moveToTheme, recordImport, undo } from "../src/map.js";
import { BLUEPRINT, cleanBp, createNote, getNote, listNotes, saveNote, updateNote, type PartIn } from "../src/notes.js";
import { answerItem, getQuiz, listQuiz, noteFromItem, startQuiz } from "../src/quiz.js";
import { backToBlueprint, buildAnswer, fillFromConv, listBlueprints, makeBlueprint, noteFromGap, SimpleAsk } from "../src/blueprint.js";
import { seal, unseal } from "../src/secret.js";
import Database from "better-sqlite3";
import { MIGRATIONS, openDb } from "../src/db.js";
import { addKind, deleteKind, deleteTemplate, listKinds, listTemplates, restoreKind, restoreTemplate, updateKind, updateTemplate, saveTemplate } from "../src/templates.js";
import { importSample, setup } from "./helpers.js";

const part = (key: string, kind: string, text: string, i: number): PartIn => ({ key, kind, label: "", text, x: 40 + i * 380, y: 130, w: 320, fromConv: null });

describe("会話の本文は暗号化して保存する", () => {
  it("seal と unseal で元に戻り、保存された中身に元の文は見えない", () => {
    const ctx = setup();
    const b = seal("円高になると株は下がる？");
    expect(unseal(b)).toBe("円高になると株は下がる？");
    expect(b.toString("utf8")).not.toContain("円高");
    ctx.db.close();
  });

  it("取り込んだ会話の発言も、読み出すと元の文になる", async () => {
    const ctx = setup();
    const r = await importConv(ctx, parsePaste("あなた：PERって何？\nChatGPT：株価収益率のことです。", ctx.today));
    expect(r.status).toBe("saved");
    const raw = ctx.db.prepare("SELECT body FROM turns WHERE conv_id = ?").all(r.id) as { body: Buffer }[];
    expect(raw.every((t) => !Buffer.from(t.body).toString("utf8").includes("PER"))).toBe(true);
    expect(readTurns(ctx.db, r.id).map((t) => t.text)).toEqual(["PERって何？", "株価収益率のことです。"]);
    // 同じ会話は二重に取り込まない
    const again = await importConv(ctx, parsePaste("あなた：PERって何？\nChatGPT：株価収益率のことです。", ctx.today));
    expect(again).toMatchObject({ status: "duplicate", id: r.id });
    ctx.db.close();
  });
});

describe("地図", () => {
  it("取り込んだ会話がテーマの円の中に ○ として並び、直しは元に戻せる", async () => {
    const ctx = setup();
    const ids = await importSample(ctx);
    const m = mapView(ctx.db);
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
    const op1 = merge(ctx.db, a, b);
    expect(mapView(ctx.db).nodes.some((n) => n.ref === a)).toBe(false);
    undo(ctx.db, op1);
    expect(mapView(ctx.db).nodes.some((n) => n.ref === a)).toBe(true);

    const op2 = hide(ctx.db, b);
    expect(mapView(ctx.db).counts.convs).toBe(18);
    undo(ctx.db, op2);
    expect(mapView(ctx.db).counts.convs).toBe(19);

    const op3 = chooseParent(ctx.db, b, a);
    expect(mapView(ctx.db).nodes.find((n) => n.ref === b)!.parent).toBe(a);
    undo(ctx.db, op3);
    expect(mapView(ctx.db).nodes.find((n) => n.ref === b)!.parent).toBeNull();

    // 取り込みも取り消せる（会話ごと消える）
    const r = await importConv(ctx, parsePaste("あなた：新しい質問", ctx.today), { mask: true });
    const op4 = recordImport(ctx.db, r.ref);
    undo(ctx.db, op4);
    expect(mapView(ctx.db).nodes.some((n) => n.ref === r.ref)).toBe(false);
    expect(() => undo(ctx.db, op4)).toThrow(/元に戻せる/);
    ctx.db.close();
  });

  it("点はテーマの円の中で動かせ、ほかのテーマへ移すのは元に戻せる", async () => {
    const ctx = setup();
    await importSample(ctx);
    const m = mapView(ctx.db);
    const pos = (v: ReturnType<typeof mapView>) => new Map(v.nodes.map((n) => [n.ref, [n.x, n.y, n.theme]]));
    const n = m.nodes[0]!;
    const c = m.themes.find((t) => t.id === n.theme)!;

    // 同じ円の中：落とした位置に止まり、ほかの点は動かない
    const tx = Math.round(c.cx + c.r * 0.3);
    moveNode(ctx.db, n.ref, tx, c.cy);
    const m2 = mapView(ctx.db);
    const want = pos(m);
    want.set(n.ref, [tx, c.cy, n.theme]);
    expect(pos(m2)).toEqual(want);
    expect(() => moveNode(ctx.db, n.ref, c.cx + c.r * 2, c.cy)).toThrow(/円の中/);

    // ほかの円へ：テーマが変わり、元に戻すと前の位置に帰る
    const t2 = m2.themes.find((t) => t.id !== n.theme)!;
    const op = moveToTheme(ctx.db, n.ref, t2.id, t2.cx, t2.cy);
    expect(mapView(ctx.db).nodes.find((v) => v.ref === n.ref)!.theme).toBe(t2.id);
    undo(ctx.db, op);
    expect(pos(mapView(ctx.db))).toEqual(pos(m2));
    ctx.db.close();
  });
});

describe("テーマの円を動かす", () => {
  it("円ごと動き、中の点もついてくる。ほかの円とは重ならず、ほかの円は動かない", async () => {
    const ctx = setup();
    await importSample(ctx);
    const m = mapView(ctx.db);
    const t = m.themes[0]!;
    const far = Math.round(Math.max(...m.themes.map((o) => Math.hypot(o.cx, o.cy) + o.r)) + t.r + 100);
    moveTheme(ctx.db, t.id, far, 0);
    const m2 = mapView(ctx.db);
    expect(m2.themes.find((o) => o.id === t.id)).toMatchObject({ cx: far, cy: 0 });
    for (const o of m.themes) if (o.id !== t.id) expect(m2.themes.find((x) => x.id === o.id)).toMatchObject({ cx: o.cx, cy: o.cy });
    for (const n of m.nodes.filter((v) => v.theme === t.id)) {
      const after = m2.nodes.find((v) => v.ref === n.ref)!;
      expect([after.x - n.x, after.y - n.y]).toEqual([far - t.cx, 0 - t.cy]);
    }
    // ほかの円に重なる位置へは置けない
    const other = m2.themes.find((o) => o.id !== t.id)!;
    expect(() => moveTheme(ctx.db, t.id, other.cx + 5, other.cy)).toThrow(/重なります/);
    // 縁が触れていなければ、すきまが小さくても置ける
    // （いちばん右に動かした円 t のすぐ右へ、ほかの円を置く）
    const near = far + t.r + other.r + 6;
    moveTheme(ctx.db, other.id, near, 0);
    expect(mapView(ctx.db).themes.find((o) => o.id === other.id)).toMatchObject({ cx: near, cy: 0 });
    // 円どうしは重ならない
    const m3 = mapView(ctx.db);
    for (const a of m3.themes) for (const b of m3.themes) if (a.id < b.id) expect(Math.hypot(a.cx - b.cx, a.cy - b.cy)).toBeGreaterThanOrEqual(a.r + b.r);
    ctx.db.close();
  });
});

describe("名前を Wakeline に変えた", () => {
  it("前に Nokoru として作った説明の会話は、Wakeline の会話になる", () => {
    const file = path.join(mkdtempSync(path.join(tmpdir(), "wakeline-")), "t.sqlite");
    const before = MIGRATIONS.findIndex((m) => m.includes("source = 'wakeline'"));
    expect(before).toBeGreaterThan(0);
    let db = new Database(file);
    db.exec(MIGRATIONS.slice(0, before).join("\n"));
    db.prepare("INSERT INTO convs(source, ai, fingerprint, title, day, imported_at) VALUES ('nokoru', 'Nokoru', 'f', '説明', '2026-12-01', '2026-12-01')").run();
    db.pragma(`user_version = ${before}`);
    db.close();
    db = openDb(file);
    expect(db.prepare("SELECT source, ai FROM convs").get()).toEqual({ source: "wakeline", ai: "Wakeline" });
  });
});

describe("テーマを決めていない点", () => {
  it("前に入れた、テーマのない点と「分類できなかったもの」は「その他」に入り、地図に載る", () => {
    const file = path.join(mkdtempSync(path.join(tmpdir(), "wakeline-")), "t.sqlite");
    // 「その他」を入れる前（2つめの変更まで）のデータベースを作る
    let db = new Database(file);
    db.exec(MIGRATIONS[0]! + MIGRATIONS[1]!);
    const add = (title: string, theme: number | null) =>
      db
        .prepare("INSERT INTO convs(source, ai, fingerprint, title, theme_id, day, imported_at) VALUES ('paste', 'AI', ?, ?, ?, '2026-12-01', '2026-12-01')")
        .run(title, title, theme);
    add("テーマなし", null);
    add("分けられなかった", Number(db.prepare("INSERT INTO themes(name, created_at) VALUES ('分類できなかったもの', '')").run().lastInsertRowid));
    db.pragma("user_version = 2");
    db.close();
    db = openDb(file);
    const m = mapView(db);
    expect(m.themes.map((t) => t.name)).toEqual(["その他"]);
    expect(m.nodes.map((n) => n.label).sort()).toEqual(["テーマなし", "分けられなかった"].sort());
    expect(db.prepare("SELECT COUNT(*) n FROM themes WHERE name = '分類できなかったもの'").get()).toEqual({ n: 0 });
    db.close();
  });
});

describe("ノート", () => {
  it("横に開いた会話とつながり、地図に ● として載り、探せる", async () => {
    const ctx = setup();
    const ids = await importSample(ctx);
    const conv = ids.get("為替と日経平均")!;
    const id = createNote(ctx.db, ctx.today, {
      title: "為替と株価の動き",
      sideConv: conv,
      parts: [part("p0", "sum", "為替と株価の動きには、あまり関係がないように見えた。", 0), part("p1", "q", "見ている期間が短いから？", 1)],
      links: [["p0", "p1"]],
    });
    const r = await saveNote(ctx, id);
    expect(r.ref).toBe(`n${id}`);
    expect(r.sources).toBe(1);
    const n = getNote(ctx.db, id)!;
    expect(n.status).toBe("saved");
    expect(n.sources.map((s) => s.id)).toEqual([conv]);
    const m = mapView(ctx.db);
    expect(m.nodes.find((x) => x.ref === `n${id}`)?.kind).toBe("note");
    expect(m.sources).toContainEqual({ note: `n${id}`, conv: `c${conv}` });
    expect(m.counts.noted).toBe(1);
    expect(listNotes(ctx.db, "期間が短い").map((x) => x.id)).toEqual([id]);
    expect(listNotes(ctx.db, "どこにもない言葉")).toEqual([]);
    ctx.db.close();
  });
});

describe("部品と雛形", () => {
  it("作った部品と雛形は直して削除でき、元に戻せる。最初からある雛形は直せず、消した部品を置いたノートは中身が残る", () => {
    const ctx = setup();
    const k = addKind(ctx.db, "仮説", "pink");
    const id = createNote(ctx.db, ctx.today, { title: "仮説のノート", parts: [{ ...part("p0", `u${k.id}`, "円高だと下がる？", 0), label: "仮説" }], links: [] });
    expect(k.shape).toBe("rect");
    expect(updateKind(ctx.db, k.id, "見立て", "yellow", "diamond")).toEqual({ id: k.id, name: "見立て", swatch: "yellow", shape: "diamond" });
    expect(addKind(ctx.db, "x", "pink", "star").shape).toBe("rect");
    const gone = deleteKind(ctx.db, k.id);
    expect(listKinds(ctx.db).map((x) => x.name)).toEqual(["x"]);
    expect(restoreKind(ctx.db, gone)).toEqual({ id: k.id, name: "見立て", swatch: "yellow", shape: "diamond" });
    deleteKind(ctx.db, k.id);
    const p0 = getNote(ctx.db, id)!.parts[0]!;
    expect([p0.label, p0.text]).toEqual(["仮説", "円高だと下がる？"]);
    expect(() => updateKind(ctx.db, k.id, "x", "pink")).toThrow();

    const t = saveTemplate(ctx.db, "私の型", [{ kind: "sum", x: 40, y: 130, w: 300, label: "まとめ" }], []);
    expect(updateTemplate(ctx.db, t.id, "  新しい型 ").name).toBe("新しい型");
    const moved = updateTemplate(ctx.db, t.id, "新しい型", [{ kind: "q", x: 60, y: 200, w: 280 }, { kind: "sum", x: 400, y: 200, w: 280 }], [[0, 1]]);
    expect([moved.items.map((i) => i.kind), moved.links]).toEqual([["q", "sum"], [[0, 1]]]);
    expect(() => updateTemplate(ctx.db, t.id, " ")).toThrow();
    expect(() => updateTemplate(ctx.db, t.id, "空", [])).toThrow();
    expect(() => updateTemplate(ctx.db, "b-kj", "x")).toThrow();
    expect(() => deleteTemplate(ctx.db, "b-kj")).toThrow();
    const back = restoreTemplate(ctx.db, deleteTemplate(ctx.db, t.id));
    expect([back.id, back.name, back.items.map((i) => i.kind)]).toEqual([t.id, "新しい型", ["q", "sum"]]);
    deleteTemplate(ctx.db, t.id);
    expect(listTemplates(ctx.db).some((x) => x.id === t.id)).toBe(false);
    ctx.db.close();
  });
});

describe("線の種類・囲み・大きさ", () => {
  it("ノートと雛形に、線の向き・点線・言葉と、囲みと部品の高さが残る", () => {
    const ctx = setup();
    const frame: PartIn = { key: "f", kind: "frame", label: "グループ", text: "", x: 20, y: 110, w: 700, h: 300, fromConv: null };
    const id = createNote(ctx.db, ctx.today, {
      title: "線と囲み",
      parts: [frame, part("a", "basis", "根拠", 0), { ...part("b", "sum", "主張", 1), h: 160 }],
      links: [
        ["a", "b", { dir: ">", label: "だから" }],
        ["b", "f", { dir: "<>", dash: true }],
        ["a", "f", { dir: "x" as never, label: "" }],
        ["f", "a", { label: "あ".repeat(70) }],
      ],
    });
    const n = getNote(ctx.db, id)!;
    expect(n.parts.map((p) => [p.kind, p.h])).toEqual([["frame", 300], ["basis", 0], ["sum", 160]]);
    expect(n.links).toEqual([["a", "b", { dir: ">", label: "だから" }], ["b", "f", { dir: "<>", dash: true }], ["a", "f"], ["f", "a", { label: "あ".repeat(60) }]]);

    const t = saveTemplate(ctx.db, "線の型", [{ kind: "frame", x: 20, y: 110, w: 700, h: 300, label: "グループ" }, { kind: "q", x: 60, y: 160, w: 200 }], [[1, 0, { dir: "<", label: "  とは " }]]);
    expect(t.items[0]).toEqual({ kind: "frame", x: 20, y: 110, w: 700, h: 300, label: "グループ" });
    expect(t.links).toEqual([[1, 0, { dir: "<", label: "とは" }]]);
    ctx.db.close();
  });
});

describe("分析", () => {
  it("聞き直しを見つけ、過去と比べ、テーマの要点をまとめる", async () => {
    const ctx = setup();
    const ids = await importSample(ctx);
    const groups = repeatGroups(ctx.db);
    expect(groups.length).toBeGreaterThan(0);
    // 同じ会話の中での聞き直しは1回と数える
    for (const g of groups) expect(new Set(g.items.map((i) => i.convId)).size).toBeGreaterThanOrEqual(2);

    const old = createNote(ctx.db, "2026-11-01", { title: "円高と株価のきほん", parts: [part("p0", "sum", "円高になると、日本の株は下がる。", 0)], links: [] });
    await saveNote({ ...ctx, today: "2026-11-01" }, old);
    const now = createNote(ctx.db, ctx.today, {
      title: "円高の日",
      sideConv: ids.get("円高と日経平均の関係")!,
      parts: [part("p0", "sum", "1日の値動きは複数の要因で決まり、円高だけが原因とは言えない。", 0)],
      links: [],
    });
    await saveNote(ctx, now);
    for (const cell of ["A", "B", "C", "D"] as const) {
      const items = await runCell(ctx, now, cell);
      expect(Array.isArray(items)).toBe(true);
    }

    const theme = mapView(ctx.db).nodes.find((n) => n.ref === `n${now}`)!.theme;
    const brief = (await themeBrief(ctx.db, theme))!;
    expect(brief.count).toBe(2);
    expect(brief.secs.sum.map((i: { text: string }) => i.text)).toContain("1日の値動きは複数の要因で決まり、円高だけが原因とは言えない。");
    ctx.db.close();
  });
});

describe("テスト（本当に理解しているか）", () => {
  it("テーマで聞いたことから問いを作り、受け取った AI の返答を根拠に答えを確かめ、ノートにできる", async () => {
    const ctx = setup();
    const ids = await importSample(ctx);
    const list = listQuiz(ctx).themes;
    expect(list.length).toBeGreaterThan(0);
    const theme = mapView(ctx.db).nodes.find((n) => n.ref === `c${ids.get("円高と日経平均の関係")}`)!.theme;
    expect(list.find((t) => t.id === theme)!.last).toBeNull();

    const { id } = await startQuiz(ctx, theme);
    const q = getQuiz(ctx, id);
    expect(q.items.length).toBeGreaterThan(0);
    expect(q.items.length).toBeLessThanOrEqual(3);
    expect(q.items.every((i) => i.question.endsWith("？") && i.answer === null && i.asked.length > 0)).toBe(true);

    // 答えを確かめる：根拠の文は、出題の元にした会話の AI の返答に本当にある
    const it0 = q.items[0]!;
    const done = await answerItem(ctx, it0.id, "円高で輸出企業の利益が減るから");
    expect(["ok", "part", "no"]).toContain(done.verdict);
    for (const p of [...done.result!.missing, ...done.result!.wrong]) {
      const ai = readTurns(ctx.db, p.conv.id).filter((t) => t.role === "ai").map((t) => t.text.replace(/\s/g, "")).join("");
      expect(ai).toContain(p.quote.replace(/[\s「」『』"“”]/g, ""));
    }
    // 「分からない」（空の答え）は、言えていないことになる
    if (q.items[1]) {
      const none = await answerItem(ctx, q.items[1].id, "");
      expect(none.verdict).toBe("no");
      expect(none.result!.said).toEqual([]);
    }
    expect(listQuiz(ctx).themes.find((t) => t.id === theme)!.last).toMatchObject({ id, done: q.items[1] ? 2 : 1 });

    // ノートにする：問い・自分の答え・足りないところの文。2 回押しても同じノート
    const n1 = noteFromItem(ctx, it0.id);
    expect(noteFromItem(ctx, it0.id)).toEqual(n1);
    const note = getNote(ctx.db, n1.id)!;
    expect(note.title).toBe(it0.question);
    expect(note.parts.find((p) => p.kind === "q")!.text).toBe(it0.question);
    expect(note.parts.find((p) => p.kind === "sum")!.text).toBe("円高で輸出企業の利益が減るから");
    expect(note.parts.filter((p) => p.kind === "none").length).toBe(done.result!.missing.length + done.result!.wrong.length);
    ctx.db.close();
  });

  it("AI が会話にない文を根拠にしたら、その点は出さない", async () => {
    const ctx = setup();
    const ids = await importSample(ctx);
    const theme = mapView(ctx.db).nodes.find((n) => n.ref === `c${ids.get("円高と日経平均の関係")}`)!.theme;
    const { id } = await startQuiz(ctx, theme);
    const item = getQuiz(ctx, id).items[0]!;
    const src = (ctx.db.prepare("SELECT convs FROM quiz_items WHERE id = ?").get(item.id) as { convs: string }).convs;
    const conv = (JSON.parse(src) as number[])[0]!;
    const real = readTurns(ctx.db, conv).find((t) => t.role === "ai")!.text.split("。")[0]! + "。";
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
    ctx.db.close();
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

describe("問いの設計図", () => {
  it("問いを分け、整理した部品と照らし合わせ、？に番号と質問をつける", async () => {
    const ctx = setup();
    const old = createNote(ctx.db, "2026-11-01", {
      title: "円高と株価のきほん",
      parts: [part("p0", "sum", "円高とは何か：円の値打ちが上がること。", 0), part("p1", "sum", "日経平均はどう決まるのか：大きな会社の株価の平均で決まる。", 1)],
      links: [],
    });
    await saveNote({ ...ctx, today: "2026-11-01" }, old);
    await expect(makeBlueprint(ctx, "  ")).rejects.toThrow("問いを書いてください");

    const { id } = await makeBlueprint(ctx, "円高が進むと、日経平均はどのくらい下がる？");
    const n = getNote(ctx.db, id)!;
    expect(n.template).toBe(BLUEPRINT);
    expect(n.status).toBe("draft");
    const q = n.parts.filter((p) => p.kind === "q");
    expect(q.map((p) => p.text)).toEqual(["円高が進むと、日経平均はどのくらい下がる？"]);
    const rest = n.parts.filter((p) => p.kind !== "q");
    expect(rest.length).toBeGreaterThanOrEqual(4);
    expect(rest.every((p) => p.bp)).toBe(true);
    // どの部品も、線で問いへつながる
    expect(n.links.length).toBe(rest.length);
    // 使える部品は元のノートを指し、同じ部品は二度使わない
    const known = rest.filter((p) => p.bp!.state !== "gap");
    expect(known.length).toBeGreaterThan(0);
    expect(known.every((p) => p.bp!.src?.note === old)).toBe(true);
    expect(new Set(known.map((p) => p.bp!.src!.key)).size).toBe(known.length);
    // まだ分からない部品には 1 から順の番号と、外の AI に聞く質問がある
    const todo = rest.filter((p) => p.bp!.state !== "known");
    expect(todo.map((p) => p.bp!.no).sort()).toEqual(todo.map((_, i) => i + 1));
    expect(todo.every((p) => (p.bp!.ask ?? "").length > 0)).toBe(true);
    expect(rest.filter((p) => p.bp!.state === "gap").every((p) => p.kind === "gap")).toBe(true);

    // 一覧の数
    const [b] = listBlueprints(ctx);
    expect(b!.id).toBe(id);
    expect(b!.count.known + b!.count.part + b!.count.gap).toBe(rest.length);

    // 書き直して保存しても設計図の情報は残る
    updateNote(ctx.db, id, { title: n.title, template: n.template, sideConv: null, parts: n.parts, links: n.links });
    expect(getNote(ctx.db, id)!.parts.map((p) => p.bp)).toEqual(n.parts.map((p) => p.bp));

    // 設計図のノートは次の設計図の部品の候補にならない
    await saveNote(ctx, id);
    const second = getNote(ctx.db, (await makeBlueprint(ctx, "円高はなぜ株価に効く？")).id)!;
    expect(second.parts.every((p) => !p.bp?.src || p.bp.src.note === old)).toBe(true);
    ctx.db.close();
  });

  it("問いの設計図：1回聞けば済む疑問は止め、作りたい・決めたいときは決めることと材料にも分ける", async () => {
    const ctx = setup();
    // ふつうの疑問：作らずに知らせる。「それでも作る」なら作る（何をしたいかは「知りたい」）
    await expect(makeBlueprint(ctx, "円高とは？")).rejects.toBeInstanceOf(SimpleAsk);
    const plain = getNote(ctx.db, (await makeBlueprint(ctx, "円高とは？", true)).id)!;
    expect(plain.parts.find((p) => p.key === "q")!.label).toBe("知りたい");
    // 作りたい：問いの部品に「作りたい」、？ には 決めること・材料 も入る
    const make = getNote(ctx.db, (await makeBlueprint(ctx, "家計簿アプリを作りたい")).id)!;
    expect(make.parts.find((p) => p.key === "q")!.label).toBe("作りたい");
    const labels = make.parts.filter((p) => p.kind === "gap").map((p) => p.label);
    expect(labels).toContain("決めること");
    expect(labels).toContain("材料");
    // 決めることの ？ には、選べる道と目安を聞く質問
    const decide = make.parts.find((p) => p.label === "決めること")!;
    expect(decide.bp!.ask).toContain("選ぶときの目安");
    // 決めたい
    const dec = getNote(ctx.db, (await makeBlueprint(ctx, "自分に合う積み立て方を決めたい")).id)!;
    expect(dec.parts.find((p) => p.key === "q")!.label).toBe("決めたい");
    ctx.db.close();
  });

  it("外の AI との会話から ？ の手がかりを探し、？ からノートを作り、保存すると ？ が埋まる", async () => {
    const ctx = setup();
    const old = createNote(ctx.db, "2026-11-01", { title: "円高のきほん", parts: [part("p0", "sum", "円高とは何か：円の値打ちが上がること。", 0)], links: [] });
    await saveNote({ ...ctx, today: "2026-11-01" }, old);
    await expect(fillFromConv(ctx, old, 1)).rejects.toThrow("問いの設計図が見つかりません");
    const { id } = await makeBlueprint(ctx, "円高が進むと、日経平均はどのくらい下がる？");
    await expect(fillFromConv(ctx, id, 999)).rejects.toThrow("聞いたことが見つかりません");
    const conv = await importConv(
      ctx,
      parsePaste("あなた：円高が日経平均に効く仕組みは？\nChatGPT：日経平均には輸出企業が多いので、円高は日経平均の重しになりやすいです。\nあなた：ありがとう", ctx.today),
      { mask: true },
    );

    // 手がかり：自分の質問ではなく、AI の返答の文をそのまま
    const { items } = await fillFromConv(ctx, id, conv.id);
    expect(items.length).toBeGreaterThan(0);
    const n = getNote(ctx.db, id)!;
    for (const it of items) {
      expect(n.parts.find((p) => p.key === it.key)!.bp!.state).not.toBe("known");
      expect(it.fill.conv.id).toBe(conv.id);
      expect(it.fill.quote).toContain("輸出企業");
    }
    // 会話にない文を返されたら捨てる
    const gapNo = n.parts.find((p) => p.bp?.state === "gap")!.bp!.no!;
    const liar = { ...ctx, llm: { modelFor: () => "mock", run: async () => ({ items: [{ no: gapNo, quote: "会話にない文です。" }] }) } as never };
    expect((await fillFromConv(liar, id, conv.id)).items).toEqual([]);

    // 手がかりを付けて保存してから、？ からノートを作る
    const key = items[0]!.key;
    const withFill = n.parts.map((p) => (p.key === key ? { ...p, bp: { ...p.bp!, fill: items[0]!.fill } } : p));
    updateNote(ctx.db, id, { title: n.title, template: n.template, sideConv: null, parts: withFill, links: n.links });
    const child = noteFromGap(ctx, id, key).id;
    const c = getNote(ctx.db, child)!;
    expect(c.from).toEqual({ bp: id, key, title: n.title });
    expect(c.sideConv).toBe(conv.id);
    expect(c.parts.find((p) => p.kind === "q")!.text).toBe(n.parts.find((p) => p.key === key)!.bp!.need);
    expect(c.parts.find((p) => p.kind === "none")).toMatchObject({ text: items[0]!.fill.quote, fromConv: conv.id });
    // 設計図の ？ はノートを覚え、渡した手がかりは消える。もう一度押すと同じノート
    const after = getNote(ctx.db, id)!.parts.find((p) => p.key === key)!.bp!;
    expect(after.note).toBe(child);
    expect(after.fill).toBeUndefined();
    expect(noteFromGap(ctx, id, key).id).toBe(child);

    // まとめを書かずに保存：まだ埋まらない
    await saveNote(ctx, child);
    expect(backToBlueprint(ctx, child)).toEqual({ id, title: n.title, filled: false });
    // まとめを書いて保存：？ が「使える」になり、点線が実線になる
    updateNote(ctx.db, child, { ...c, parts: c.parts.map((p) => (p.kind === "sum" ? { ...p, text: "輸出企業の利益が減るので、日経平均は下がりやすい。" } : p)) });
    await saveNote(ctx, child);
    expect(backToBlueprint(ctx, child)!.filled).toBe(true);
    const b = getNote(ctx.db, id)!;
    const filled = b.parts.find((p) => p.key === key)!;
    expect(filled).toMatchObject({ kind: "sum", text: "輸出企業の利益が減るので、日経平均は下がりやすい。" });
    expect(filled.bp).toMatchObject({ state: "known", note: child, src: { note: child } });
    expect(b.links.find(([a]) => a === key)![2]?.dash).toBeUndefined();
    // 埋まった ？ からはノートを作れない
    expect(() => noteFromGap(ctx, id, key)).toThrow("もう埋まっています");

    // 答え：？ を除いた部品から組み立て、まだ ？ が残っていれば言えないことを添える
    const { text } = await buildAnswer(ctx, id);
    expect(text).toContain("円の値打ちが上がること");
    expect(text).toContain("輸出企業の利益が減る");
    expect(text).toContain("まだ言えないこと");
    ctx.db.close();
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
