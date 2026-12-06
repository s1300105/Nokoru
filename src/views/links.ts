import { LINK_TYPES, type LinkType } from "../engine/schema.js";
import { html, type Raw } from "./html.js";
import { icon } from "./icons.js";

/** 線を文で読む（候補を確かめるときの問いかけ） */
export function linkSentence(self: string, other: string, type: LinkType, direction: "out" | "in"): string {
  const [a, b] = direction === "out" ? [self, other] : [other, self];
  switch (type) {
    case "前提":
      return `「${a}」は「${b}」の前提`;
    case "具体例":
      return `「${a}」は「${b}」の具体例`;
    case "対比":
      return `「${self}」と「${other}」は対比`;
    case "同じ考え方":
      return `「${self}」と「${other}」は同じ考え方`;
  }
}

const TYPE_HINT: Record<LinkType, string> = {
  前提: "片方を分かっていないと、もう片方が分からない",
  対比: "比べると、互いの特徴が分かる",
  同じ考え方: "根にある考え方が同じ",
  具体例: "片方が、もう片方の具体例",
};

/**
 * つなぐ：線の種類を1タップで選ぶボタン。
 * 候補なら AI の案に印を付け、確かめ済みなら今の種類を押した状態にする。
 */
export function linkTypeButtons(edgeId: number, current: LinkType, opts: { confirmed?: boolean } = {}): Raw {
  return html`<div class="link-types" role="group" aria-label="線の種類">
  ${LINK_TYPES.map(
    (t) =>
      html`<button type="button" class="lt${t === current ? (opts.confirmed ? " is-current" : " is-ai") : ""}" title="${TYPE_HINT[t]}" data-post="/api/edges/${edgeId}" data-body='${JSON.stringify({ action: "type", type: t })}' data-done="「${t}」でつなぎました"${
        t === current ? html` aria-pressed="${opts.confirmed ? "true" : "false"}"` : ""
      }>${t}${t === current && !opts.confirmed ? html`<small>AIの案</small>` : ""}</button>`,
  )}
  ${
    opts.confirmed && (current === "前提" || current === "具体例")
      ? html`<button type="button" class="lt lt-sub" data-post="/api/edges/${edgeId}" data-body='${JSON.stringify({ action: "reverse" })}' data-done="向きを逆にしました" title="向きを逆にする">${icon("swap", 15)}<span>向きを逆に</span></button>`
      : ""
  }
  <button type="button" class="lt lt-sub" data-post="/api/edges/${edgeId}" data-body='${JSON.stringify({ action: "reject" })}' data-done="${opts.confirmed ? "線を外しました" : "関係なしにしました"}">${icon("x", 15)}<span>${opts.confirmed ? "外す" : "関係なし"}</span></button>
</div>`;
}
