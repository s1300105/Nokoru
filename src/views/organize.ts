import type { OrganizeView } from "../repo/read.js";
import { emptyState, kindChip, layout } from "./common.js";
import { html } from "./html.js";
import { icon } from "./icons.js";
import { linkSentence, linkTypeButtons } from "./links.js";

/** 自分で整理する：未整理の部品、確かめる線、自分で組む対象 */
export function organizePage(opts: { view: OrganizeView; todayStr: string; pending: number }): string {
  const { kitNodes, proposed, targets } = opts.view;
  const hero = html`
    <h1>整理する</h1>
    <p class="lead">部品はAIが用意し、組み立てはあなたがします。自分で組むのは、星を付けたノードと聞き直したノードです。いつでも「おまかせ」にできます。</p>`;
  const nothing = !kitNodes.length && !proposed.length && !targets.length;
  const body = nothing
    ? emptyState("いま整理するものはありません", "ノードに星を付けるか、同じことを聞き直すと、ここに自分で組む部品が届きます。", {
        href: "/map",
        label: "地図でノードを見る",
        icon: "map",
      })
    : html`
<div class="org-grid">
  <section class="org-block" aria-labelledby="kit-h">
    <h2 id="kit-h">${icon("layers", 20)}未整理の部品</h2>
    ${
      kitNodes.length
        ? html`<ul class="org-list">${kitNodes.map(
            (n) => html`<li><a class="org-item" href="/nodes/${n.id}#kit">
        <span class="org-tags">${kindChip(n.kind)}${n.starred ? html`<span class="tag tag-star">${icon("star", 13)}星</span>` : ""}${
          n.reasked ? html`<span class="tag tag-again">${icon("repeat", 13)}聞き直し</span>` : ""
        }</span>
        <span class="org-title">${n.title}</span>
        <span class="org-count">${n.kit}個<span class="sr-only">の未整理の部品</span>${icon("arrowRight", 18)}</span>
      </a></li>`,
          )}</ul>`
        : html`<p class="muted">未整理の部品はありません。</p>`
    }
  </section>
  <section class="org-block" aria-labelledby="links-h">
    <h2 id="links-h">${icon("link", 20)}確かめる線</h2>
    <p class="muted">AIが出した関係の候補です。種類を1つ選ぶと確かめたことになります。</p>
    ${
      proposed.length
        ? html`<div class="link-cands">${proposed.map(
            (e) => html`<div class="link-cand">
      <p><a href="/nodes/${e.aId}">${e.aTitle}</a> ― <a href="/nodes/${e.bId}">${e.bTitle}</a></p>
      <p class="cand-sentence">${linkSentence(e.aTitle, e.bTitle, e.type, "out")}？</p>
      ${linkTypeButtons(e.edgeId, e.type)}
    </div>`,
          )}</div>`
        : html`<p class="muted">確かめる線はありません。</p>`
    }
  </section>
  <section class="org-block" aria-labelledby="targets-h">
    <h2 id="targets-h">${icon("star", 20)}自分で組む対象</h2>
    ${
      targets.length
        ? html`<ul class="org-list">${targets.map(
            (n) => html`<li><a class="org-item" href="/nodes/${n.id}">
        <span class="org-tags">${kindChip(n.kind)}${n.starred ? html`<span class="tag tag-star">${icon("star", 13)}星</span>` : ""}${
          n.reasks ? html`<span class="tag tag-again">${icon("repeat", 13)}聞き直し ${n.reasks}回</span>` : ""
        }</span>
        <span class="org-title">${n.title}</span>
        <span class="org-sub">${n.ownSummary ? html`${icon("pen", 14)}${n.ownSummary}` : "自分の一言はまだありません"}</span>
      </a></li>`,
          )}</ul>`
        : html`<p class="muted">まだありません。ノードの画面で星を付けると、ここに入ります。</p>`
    }
  </section>
</div>`;
  return layout({ title: "整理する", tab: "organize", todayStr: opts.todayStr, hero, body, pageClass: "page-organize", pending: opts.pending });
}
