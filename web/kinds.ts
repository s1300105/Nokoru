import { t } from "./i18n";
/** 部品の色（UI案のとおり） */
export interface KindStyle {
  name: string;
  ink: string;
  bg: string;
  dot: string;
}

export const KINDS: Record<string, KindStyle> = {
  goal: { name: t("ゴール"), ink: "#1D4F7A", bg: "#E3EEF8", dot: "#4F8FCB" },
  reason: { name: t("理由"), ink: "#1F5246", bg: "#E1F0EC", dot: "#4E9A86" },
  basis: { name: t("根拠"), ink: "#7A3E12", bg: "#FBE9DA", dot: "#D9884A" },
  q: { name: t("問い"), ink: "#55327A", bg: "#EDE6F3", dot: "#9A73C2" },
  sum: { name: t("まとめ"), ink: "#2B5A2E", bg: "#E4F0E2", dot: "#6AA66E" },
  ng: { name: t("できなかったこと"), ink: "#8A2B22", bg: "#FBE4E1", dot: "#D86A5E" },
  tl: { name: t("見出し"), ink: "#4A4539", bg: "#ECE7DC", dot: "#A39D90" },
  ts: { name: t("メモ"), ink: "#4A4539", bg: "#ECE7DC", dot: "#A39D90" },
  none: { name: t("聞いたことから"), ink: "#4A4539", bg: "#ECE7DC", dot: "#A39D90" },
  frame: { name: t("囲み"), ink: "#4A4539", bg: "#ECE7DC", dot: "#A39D90" },
  oval: { name: t("囲み"), ink: "#4A4539", bg: "#ECE7DC", dot: "#A39D90" },
  // 前の「問いの設計図」で作った部品（残っているノートを開けるように）
  gap: { name: t("まだ分からない"), ink: "#6B4E0F", bg: "#FBF0D3", dot: "#D6A93A" },
  ans: { name: t("答え"), ink: "#7A2E14", bg: "#F7E3D8", dot: "#D6683D" },
};

/** 囲み：部品をまとめて囲む枠。動かすと中の部品も一緒に動く（frame は四角、oval は楕円） */
export const FRAMES = ["frame", "oval"];
export const isFrame = (kind: string) => FRAMES.includes(kind);

export const STANDARD = ["goal", "reason", "basis", "q", "sum", "ng", "tl", "ts"];

export const SWATCH: Record<string, KindStyle> = {
  pink: { name: t("ピンク"), ink: "#7D2E52", bg: "#F7E4EC", dot: "#D27BA2" },
  brown: { name: t("茶色"), ink: "#5B3A27", bg: "#F0E6DF", dot: "#A57B60" },
  yellow: { name: t("黄色"), ink: "#6B4E0F", bg: "#FBF0D3", dot: "#D6A93A" },
  gray: { name: t("グレー"), ink: "#4A4539", bg: "#ECE7DC", dot: "#A39D90" },
};

export interface CustomKind {
  id: number;
  name: string;
  swatch: string;
  shape: string;
}

/** 部品の形（自分で作った部品だけ選べる。最初からある部品は長方形） */
export const SHAPES: [key: string, name: string][] = [
  ["rect", t("長方形")],
  ["round", t("角丸")],
  ["pill", t("カプセル")],
  ["ellipse", t("楕円")],
  ["bubble", t("吹き出し")],
  ["sticky", t("付箋")],
  ["hexagon", t("六角形")],
  ["diamond", t("ひし形")],
  ["slant", t("平行四辺形")],
  ["arrow", t("矢印")],
];

export function shapeOf(kind: string, custom: CustomKind[] = []): string {
  const m = /^u(\d+)$/.exec(kind);
  return (m && custom.find((k) => k.id === Number(m[1]))?.shape) || "rect";
}

export function styleOf(kind: string, custom: CustomKind[] = []): KindStyle {
  if (KINDS[kind]) return KINDS[kind]!;
  const m = /^u(\d+)$/.exec(kind);
  const c = m ? custom.find((k) => k.id === Number(m[1])) : undefined;
  if (c) return { ...(SWATCH[c.swatch] ?? SWATCH.gray!), name: c.name };
  return KINDS.ts!;
}

/** 地図の線の色（関係の種類） */
export const REL = {
  答えになりそう: "#2D6CB0",
  似ている: "#3E8A4C",
} as const;

export const REL_OF_KIND: Record<string, keyof typeof REL> = {
  解決の手がかり: "答えになりそう",
  似たまとめ: "似ている",
};
