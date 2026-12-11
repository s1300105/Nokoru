/** 部品の色（UI案のとおり） */
export interface KindStyle {
  name: string;
  ink: string;
  bg: string;
  dot: string;
}

export const KINDS: Record<string, KindStyle> = {
  goal: { name: "ゴール", ink: "#1D4F7A", bg: "#E3EEF8", dot: "#4F8FCB" },
  reason: { name: "理由", ink: "#1F5246", bg: "#E1F0EC", dot: "#4E9A86" },
  basis: { name: "根拠", ink: "#7A3E12", bg: "#FBE9DA", dot: "#D9884A" },
  q: { name: "問い", ink: "#55327A", bg: "#EDE6F3", dot: "#9A73C2" },
  sum: { name: "まとめ", ink: "#2B5A2E", bg: "#E4F0E2", dot: "#6AA66E" },
  ng: { name: "できなかったこと", ink: "#8A2B22", bg: "#FBE4E1", dot: "#D86A5E" },
  tl: { name: "見出し", ink: "#4A4539", bg: "#ECE7DC", dot: "#A39D90" },
  ts: { name: "メモ", ink: "#4A4539", bg: "#ECE7DC", dot: "#A39D90" },
  none: { name: "聞いたことから", ink: "#4A4539", bg: "#ECE7DC", dot: "#A39D90" },
  frame: { name: "囲み", ink: "#4A4539", bg: "#ECE7DC", dot: "#A39D90" },
  oval: { name: "囲み", ink: "#4A4539", bg: "#ECE7DC", dot: "#A39D90" },
  // 問いの設計図の「？」（まだ分からないこと。札は「？」だけで、カーソルを合わせると「まだ分からない」）
  gap: { name: "？", ink: "#6B4E0F", bg: "#FBF0D3", dot: "#D6A93A" },
  ans: { name: "答え", ink: "#7A2E14", bg: "#F7E3D8", dot: "#D6683D" },
};

/** 囲み：部品をまとめて囲む枠。動かすと中の部品も一緒に動く（frame は四角、oval は楕円） */
export const FRAMES = ["frame", "oval"];
export const isFrame = (kind: string) => FRAMES.includes(kind);

export const STANDARD = ["goal", "reason", "basis", "q", "sum", "ng", "tl", "ts"];

export const SWATCH: Record<string, KindStyle> = {
  pink: { name: "ピンク", ink: "#7D2E52", bg: "#F7E4EC", dot: "#D27BA2" },
  brown: { name: "茶色", ink: "#5B3A27", bg: "#F0E6DF", dot: "#A57B60" },
  yellow: { name: "黄色", ink: "#6B4E0F", bg: "#FBF0D3", dot: "#D6A93A" },
  gray: { name: "グレー", ink: "#4A4539", bg: "#ECE7DC", dot: "#A39D90" },
};

export interface CustomKind {
  id: number;
  name: string;
  swatch: string;
  shape: string;
}

/** 部品の形（自分で作った部品だけ選べる。最初からある部品は長方形） */
export const SHAPES: [key: string, name: string][] = [
  ["rect", "長方形"],
  ["round", "角丸"],
  ["pill", "カプセル"],
  ["ellipse", "楕円"],
  ["bubble", "吹き出し"],
  ["sticky", "付箋"],
  ["hexagon", "六角形"],
  ["diamond", "ひし形"],
  ["slant", "平行四辺形"],
  ["arrow", "矢印"],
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
  解けそう: "#2D6CB0",
  似ている: "#3E8A4C",
  食い違う: "#B8532F",
  問いがつながる: "#7A4FA8",
  同じテーマ: "#A39D90",
  遠い: "#D6D0C2",
} as const;

export const REL_OF_KIND: Record<string, keyof typeof REL> = {
  解決の手がかり: "解けそう",
  似たまとめ: "似ている",
  相反するまとめ: "食い違う",
  関連する問い: "問いがつながる",
  同じテーマ: "同じテーマ",
};
