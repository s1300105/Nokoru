/**
 * 個人のメニュー。ふだん使うものだけを並べ、ほかの機能（テスト・部品と雛形・テーマ別の要点）は「ほかの機能」の中にまとめる。
 * 消してはいない。画面の URL もそのまま（ホームのカードや、ほかの画面からのリンクで開ける）。
 * 名前は日本語のまま置き、出すときに訳す（この表は試験からも読む）。
 *   [画面の名前（URL の先頭）, 名前, リンク, この画面のときも「今いる」にする画面]
 */
export type NavItem = readonly [key: string, label: string, href: string, also?: readonly string[]];

export const NAV: readonly NavItem[] = [
  ["", "ホーム", "#/"],
  ["convs", "AIに聞いたこと", "#/convs"],
  // ノート一覧と、ノートを書く画面（新しく書くのは、一覧の「新しく書く」から）
  ["notes", "ノート", "#/notes", ["page", "search"]],
];

/** 「ほかの機能」の中 */
export const MORE: readonly NavItem[] = [
  ["quiz", "テスト", "#/quiz"],
  ["parts", "部品と雛形", "#/parts", ["template", "part"]],
  ["themes", "テーマ別の要点", "#/themes"],
];

/** 今の画面（URL の先頭）が、その項目か */
export const isAt = (item: NavItem, at: string): boolean => item[0] === at || !!item[3]?.includes(at);
