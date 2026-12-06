import { emptyState, layout } from "./common.js";
import { html } from "./html.js";

export function notFoundPage(opts: { todayStr: string; pending: number }): string {
  const hero = html`<h1>ページが見つかりません</h1>`;
  const body = emptyState("お探しのページはありません", "URLが正しいか確かめてください。", {
    href: `/day/${opts.todayStr}`,
    label: "今日へ",
    icon: "calendar",
  });
  return layout({ title: "ページが見つかりません", tab: "none", todayStr: opts.todayStr, hero, body, pageClass: "page-404", pending: opts.pending });
}
