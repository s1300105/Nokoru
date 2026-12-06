/** 文章を比較用にそろえる（全角半角と空白の揺れを無視） */
export function normalizeText(text: string): string {
  return text.normalize("NFKC").replace(/\s+/gu, " ").trim();
}

/** 字数（コードポイント単位。日本語1文字を1字と数える） */
export function charCount(s: string): number {
  return Array.from(s).length;
}
