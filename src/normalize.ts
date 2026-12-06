/**
 * 概念名の正規化。
 * - 全角英数・半角カナなどの揺れを NFKC でそろえる
 * - 前後の空白を除き、途中の連続した空白（全角空白を含む）を半角空白1つにする
 * 表示にはこの結果を使い、同じ概念かどうかは conceptKey（大文字小文字を無視）で判定する。
 */
export function normalizeConcept(name: string): string {
  return name.normalize("NFKC").replace(/\s+/gu, " ").trim();
}

/** 同じ概念かどうかを判定するためのキー */
export function conceptKey(name: string): string {
  return normalizeConcept(name).toLowerCase();
}

/** 文章を比較用にそろえる（空白の揺れを無視） */
export function normalizeText(text: string): string {
  return text.normalize("NFKC").replace(/\s+/gu, " ").trim();
}

/** 字数（コードポイント単位。日本語1文字を1字と数える） */
export function charCount(s: string): number {
  return Array.from(s).length;
}

/** 文の数（。！？!? と、後ろに空白か文末が続く「.」で数える） */
export function sentenceCount(s: string): number {
  const t = s.trim();
  if (!t) return 0;
  const parts = t
    .split(/(?<=[。！？!?])|(?<=\.)(?=\s|$)/u)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
  return parts.length;
}
