import type { MountainList } from "../repo/read.js";
import { emptyState, kindChip, layout, shortDate } from "./common.js";
import { graphScripts } from "./day.js";
import { html } from "./html.js";
import { icon } from "./icons.js";

/** 地図：山と点で全体を見せる。拡大すると局所表示につながる */
export function mapPage(opts: { mountains: MountainList[]; todayStr: string; pending: number }): string {
  const { mountains, todayStr } = opts;
  const hero = html`
    <h1>地図</h1>
    <p class="lead">山はノードのまとまりです。点をタップすると、そのノードと周りが見えます。色が濃いほど最近触れたノード、朱の輪は聞き直したノードです。</p>`;
  if (!mountains.length) {
    return layout({
      title: "地図",
      tab: "map",
      todayStr,
      hero,
      body: emptyState("まだノードがありません", "会話を取り込むと、ここに山と点が育っていきます。"),
      pageClass: "page-map",
      pending: opts.pending,
    });
  }
  const body = html`
<section class="map-card" aria-label="地図">
  <form class="map-filters" aria-label="絞り込み">
    <label><span>型</span><select name="kind"><option value="">すべて</option><option>判断</option><option>概念</option></select></label>
    <label><span>AI</span><select name="source"><option value="">すべて</option><option value="claude">Claude</option><option value="chatgpt">ChatGPT</option><option value="gemini">Gemini</option><option value="other">その他のAI</option><option value="self">自分</option></select></label>
    <label><span>期間</span><select name="period"><option value="">すべて</option><option value="7">7日以内に触れた</option><option value="30">30日以内</option><option value="90">90日以内</option></select></label>
    <label><span>状態</span><select name="state"><option value="">すべて</option><option value="kit">未整理がある</option><option value="star">星</option><option value="reask">聞き直し</option><option value="own">自分の一言あり</option><option value="unasked">まだ聞いていない枠あり</option></select></label>
  </form>
  <div class="map-stage">
    <div class="macro-graph" role="img" aria-label="山とノードの地図。下に同じ内容の一覧があります"></div>
    <div class="map-legend" aria-hidden="true">
      <span><i class="lg lg-new"></i>7日以内</span><span><i class="lg lg-30"></i>30日以内</span><span><i class="lg lg-90"></i>90日以内</span><span><i class="lg lg-old"></i>それより前</span><span><i class="lg lg-reask"></i>聞き直し</span><span><i class="lg lg-concept"></i>概念</span><span><i class="lg lg-decision"></i>判断</span><span>点線＝確かめていない線</span>
    </div>
    <div class="map-zoom"><button type="button" data-zoom="in" aria-label="拡大">${icon("plus", 18)}</button><button type="button" data-zoom="out" aria-label="縮小"><svg class="icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M5 12h14"/></svg></button><button type="button" data-zoom="fit" aria-label="全体を表示">${icon("map", 18)}</button></div>
    <aside class="map-focus" hidden aria-live="polite"></aside>
  </div>
</section>
<section class="mountain-list" aria-labelledby="ml-h">
  <h2 id="ml-h">${icon("mountain", 20)}山とノード</h2>
  ${mountains.map(
    (m) => html`<article class="mountain" id="m${m.id}">
    <form class="mountain-name" data-api="/api/mountains/${m.id}/name" data-done="山に名前を付けました">
      <label class="sr-only" for="mn-${m.id}">山の名前</label>
      <input id="mn-${m.id}" name="name" value="${m.name}" maxlength="20" required autocomplete="off">
      ${m.namedByUser ? "" : html`<span class="tag tag-tmp" title="AIが付けた仮の名前です">仮の名前</span>`}
      <button type="submit" class="btn btn-sm btn-quiet">${m.namedByUser ? "名前を変える" : "この名前にする"}</button>
    </form>
    <ul class="mnodes">${m.nodes.map(
      (n) => html`<li><a href="/nodes/${n.id}">${kindChip(n.kind)}<span class="mn-title">${n.title}</span><span class="mn-meta">${
        n.starred ? html`${icon("star", 13)}` : ""
      }${n.reasks ? html`<span class="mn-again">${icon("repeat", 13)}${n.reasks}</span>` : ""}${shortDate(n.touchedOn, todayStr)}</span></a></li>`,
    )}</ul>
  </article>`,
  )}
</section>`;
  return layout({ title: "地図", tab: "map", todayStr, hero, body, pageClass: "page-map", pending: opts.pending, scripts: graphScripts() });
}
