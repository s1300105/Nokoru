import { nowIso } from "./config.js";
import type { DB } from "./db.js";
import { UserError } from "./map.js";
import { cleanLink, type Link } from "./notes.js";
import { t, tc } from "./i18n.js";

/**
 * 新規ページの雛形と部品。最初は白紙。AI は雛形を勧めない。
 * 部品の位置は紙の上の座標（px）。
 */
export interface TItem {
  kind: string;
  x: number;
  y: number;
  w: number;
  /** 高さ（囲みと、大きさを変えた部品だけ） */
  h?: number;
  label?: string;
}
export interface Template {
  id: string;
  name: string;
  builtin: boolean;
  titleHint: string;
  items: TItem[];
  links: Link<number>[];
}

/** 最初からある雛形（名前と見出しは日本語で持ち、出すときに builtin() でその人の言語にする） */
const BUILTIN: Template[] = [
  {
    id: "b-concept",
    name: "概念の更新",
    builtin: true,
    titleHint: "何についての理解か",
    items: [
      { kind: "ts", x: 40, y: 130, w: 300, label: "前の理解" },
      { kind: "basis", x: 40, y: 330, w: 300, label: "新しく知ったこと" },
      { kind: "sum", x: 420, y: 230, w: 340, label: "更新した理解" },
      { kind: "q", x: 420, y: 450, w: 340, label: "まだ分からないこと" },
    ],
    links: [
      [0, 2],
      [1, 2],
    ],
  },
  {
    // 根拠 →（限定）→ 主張。論拠は「根拠から主張へ」の筋を支え、裏付けが論拠を支える。反証は主張の例外
    // 線を線につなぐことはできないので、論拠は筋の途中にある「限定」へつなぐ
    id: "b-toulmin",
    name: "トゥールミン",
    builtin: true,
    titleHint: "何を主張するか",
    items: [
      { kind: "basis", x: 40, y: 150, w: 260, label: "根拠" },
      { kind: "ts", x: 390, y: 150, w: 200, label: "限定" },
      { kind: "sum", x: 680, y: 150, w: 280, label: "主張" },
      { kind: "reason", x: 360, y: 380, w: 260, label: "論拠" },
      { kind: "basis", x: 360, y: 600, w: 260, label: "裏付け" },
      { kind: "ng", x: 680, y: 380, w: 280, label: "反証" },
    ],
    links: [
      [0, 1, { dir: ">", label: "だから" }],
      [1, 2, { dir: ">" }],
      [3, 1, { dir: ">", dash: true, label: "なぜなら" }],
      [4, 3, { dir: ">", label: "支える" }],
      [5, 2, { dir: ">", dash: true, label: "ただし" }],
    ],
  },
  {
    // カードを1枚に1つずつ書き、似たものを囲みにまとめて表札（囲みの名前）をつける。囲みどうしの関係を線で描き、最後に文章にする
    // カードと囲みは増やして使う（囲みを動かすと中のカードも動く。囲みの中に囲みも入れられる）
    id: "b-kj",
    name: "KJ法",
    builtin: true,
    titleHint: "何を整理するか",
    items: [
      { kind: "frame", x: 40, y: 130, w: 440, h: 300, label: "" },
      { kind: "ts", x: 70, y: 190, w: 180, label: "カード" },
      { kind: "ts", x: 270, y: 190, w: 180, label: "カード" },
      { kind: "ts", x: 70, y: 310, w: 180, label: "カード" },
      { kind: "frame", x: 600, y: 130, w: 440, h: 300, label: "" },
      { kind: "ts", x: 630, y: 190, w: 180, label: "カード" },
      { kind: "ts", x: 830, y: 190, w: 180, label: "カード" },
      { kind: "ts", x: 630, y: 310, w: 180, label: "カード" },
      { kind: "sum", x: 40, y: 510, w: 1000, label: "文章にまとめる" },
    ],
    links: [[0, 4, { dir: ">" }]],
  },
  {
    id: "b-feynman",
    name: "ファインマン",
    builtin: true,
    titleHint: "説明したいこと",
    items: [
      { kind: "goal", x: 40, y: 120, w: 320, label: "説明したいこと" },
      { kind: "sum", x: 40, y: 280, w: 320, label: "子どもに話すように" },
      { kind: "q", x: 440, y: 280, w: 320, label: "うまく言えなかったところ" },
      { kind: "basis", x: 440, y: 470, w: 320, label: "調べ直したこと" },
      { kind: "sum", x: 40, y: 470, w: 320, label: "言い直した説明" },
    ],
    links: [
      [0, 1],
      [1, 2],
      [2, 3],
      [3, 4],
    ],
  },
  {
    id: "b-cornell",
    name: "コーネル式",
    builtin: true,
    titleHint: "題",
    items: [
      { kind: "q", x: 40, y: 120, w: 250, label: "問い・キーワード" },
      { kind: "ts", x: 330, y: 120, w: 470, label: "ノート" },
      { kind: "sum", x: 40, y: 470, w: 760, label: "まとめ" },
    ],
    links: [[0, 1]],
  },
];

/** 最初からある雛形を、その人の言語にしたもの（同じ言葉でも雛形によって訳が変わるものは、雛形の名前で引く） */
const builtin = (): Template[] =>
  BUILTIN.map((b) => ({
    ...b,
    name: t(b.name),
    titleHint: t(b.titleHint),
    items: b.items.map((i) => (i.label ? { ...i, label: tc(b.name, i.label) } : i)),
    links: b.links.map((l): Link<number> => (l[2]?.label ? [l[0], l[1], { ...l[2], label: tc(b.name, l[2].label) }] : l)),
  }));

export async function listTemplates(db: DB): Promise<Template[]> {
  const mine = ((await db.prepare("SELECT id, name, body FROM templates ORDER BY id").all()) as { id: number; name: string; body: string }[]).map((r) => ({
    id: `u-${r.id}`,
    name: r.name,
    builtin: false,
    titleHint: "",
    ...(JSON.parse(r.body) as { items: TItem[]; links: Link<number>[] }),
  }));
  return [...builtin(), ...mine];
}

const tplBody = (items: TItem[], links: unknown[]) =>
  JSON.stringify({
    items: items.slice(0, 400).map(({ kind, x, y, w, h, label }) => ({ kind: String(kind), x: Number(x) || 0, y: Number(y) || 0, w: Number(w) || 280, ...(Number(h) > 0 ? { h: Number(h) } : {}), label })),
    links: links.map((l) => cleanLink(l, Number)).filter((l) => !!l),
  });

export async function saveTemplate(db: DB, name: string, items: TItem[], links: Link<number>[]): Promise<Template> {
  const n = name.trim().slice(0, 30) || t("自分の雛形");
  const id = (await db.prepare("INSERT INTO templates(name, body, created_at) VALUES (?, ?, ?)").run(n, tplBody(items, links), nowIso())).lastInsertRowid;
  return (await listTemplates(db)).find((t) => t.id === `u-${id}`)!;
}

/** 自分の雛形の id（"u-3"）から行の番号を出す。最初からある雛形は直せない */
async function mineId(db: DB, id: string): Promise<number> {
  const m = /^u-(\d+)$/.exec(id);
  const n = m ? Number(m[1]) : 0;
  if (!n || !(await db.prepare("SELECT 1 FROM templates WHERE id = ?").get(n))) throw new UserError(t("この雛形は直せません。"));
  return n;
}

/** 名前と、部品の並び（渡したときだけ）を直す。直しても、その雛形から書いたノートは変わらない */
export async function updateTemplate(db: DB, id: string, name: string, items?: TItem[], links?: Link<number>[]): Promise<Template> {
  const n = name.trim().slice(0, 30);
  if (!n) throw new UserError(t("雛形の名前を入れてください。"));
  const row = await mineId(db, id);
  if (items) {
    if (!items.length) throw new UserError(t("部品を1つ以上置いてください。"));
    await db.prepare("UPDATE templates SET name = ?, body = ? WHERE id = ?").run(n, tplBody(items, links ?? []), row);
  } else (await db.prepare("UPDATE templates SET name = ? WHERE id = ?").run(n, row));
  return (await listTemplates(db)).find((t) => t.id === id)!;
}

/** 削除しても、その雛形から書いたノートはそのまま残る。削除した雛形を返す（元に戻すため） */
export async function deleteTemplate(db: DB, id: string): Promise<Template> {
  const t = (await listTemplates(db)).find((x) => x.id === id && !x.builtin);
  await db.prepare("DELETE FROM templates WHERE id = ?").run(await mineId(db, id));
  return t!;
}

/** 削除した雛形を、同じ番号で戻す */
export async function restoreTemplate(db: DB, tpl: Template): Promise<Template> {
  const m = /^u-(\d+)$/.exec(String(tpl?.id ?? ""));
  if (!m || !Array.isArray(tpl.items)) throw new UserError(t("戻せませんでした。"));
  await db.prepare("INSERT OR IGNORE INTO templates(id, name, body, created_at) VALUES (?, ?, ?, ?)").run(
    Number(m[1]),
    String(tpl.name).slice(0, 30),
    tplBody(tpl.items, tpl.links ?? []),
    nowIso(),
  );
  return (await listTemplates(db)).find((x) => x.id === tpl.id)!;
}

export const SWATCHES = ["pink", "brown", "yellow", "gray"] as const;
/** 部品の形。中に文字を書くので、文字が入る形だけ */
export const SHAPES = ["rect", "round", "pill", "ellipse", "bubble", "sticky", "hexagon", "diamond", "slant", "arrow"] as const;

export type Kind = { id: number; name: string; swatch: string; shape: string };

export async function listKinds(db: DB): Promise<Kind[]> {
  return (await db.prepare("SELECT id, name, swatch, shape FROM custom_kinds ORDER BY id").all()) as Kind[];
}

/** 名前・色・形をそろえる（色と形は知らないものなら、いちばんふつうのものにする） */
function clean(name: string, swatch: string, shape: string) {
  const n = String(name ?? "").trim().slice(0, 16);
  if (!n) throw new UserError(t("部品の名前を入れてください。"));
  const s = (SWATCHES as readonly string[]).includes(swatch) ? swatch : "gray";
  const h = (SHAPES as readonly string[]).includes(shape) ? shape : "rect";
  return [n, s, h] as const;
}

export async function addKind(db: DB, name: string, swatch: string, shape = "rect"): Promise<Kind> {
  const [n, s, h] = clean(name, swatch, shape);
  const id = Number((await db.prepare("INSERT INTO custom_kinds(name, swatch, shape) VALUES (?, ?, ?)").run(n, s, h)).lastInsertRowid);
  return { id, name: n, swatch: s, shape: h };
}

async function kindRow(db: DB, id: number): Promise<number> {
  if (!(await db.prepare("SELECT 1 FROM custom_kinds WHERE id = ?").get(id))) throw new UserError(t("この部品は見つかりません。"));
  return id;
}

/** 名前・色・形を直す。すでにノートに置いた部品は、見出しはそのまま、色と形は新しいものになる */
export async function updateKind(db: DB, id: number, name: string, swatch: string, shape = "rect"): Promise<Kind> {
  const [n, s, h] = clean(name, swatch, shape);
  await db.prepare("UPDATE custom_kinds SET name = ?, swatch = ?, shape = ? WHERE id = ?").run(n, s, h, await kindRow(db, id));
  return (await listKinds(db)).find((k) => k.id === id)!;
}

/** 削除しても、すでにノートに置いた部品は見出しと中身を残し、色は「メモ」になる。削除した部品を返す（元に戻すため） */
export async function deleteKind(db: DB, id: number) {
  const row = await kindRow(db, id);
  const k = (await listKinds(db)).find((x) => x.id === row)!;
  await db.prepare("DELETE FROM custom_kinds WHERE id = ?").run(id);
  return k;
}

/** 削除した部品を、同じ番号で戻す（ノートに置いた部品の色と形も戻る） */
export async function restoreKind(db: DB, k: Kind) {
  const id = Number(k?.id);
  if (!Number.isInteger(id) || id <= 0) throw new UserError(t("戻せませんでした。"));
  const [n, s, h] = clean(k.name, k.swatch, k.shape);
  await db.prepare("INSERT OR IGNORE INTO custom_kinds(id, name, swatch, shape) VALUES (?, ?, ?, ?)").run(id, n, s, h);
  return (await listKinds(db)).find((x) => x.id === id)!;
}
