import { BRIEF_SECTIONS, MAX_RELATED, relationPhrase, type BriefOptions } from "../repo/brief.js";
import type { NodeView, PartView, SlotView } from "../repo/read.js";
import { OWN_SUMMARY_MAX, PART_MAX } from "../repo/write.js";
import { LINK_TYPES } from "../engine/schema.js";
import { copyButton, graphCaption, kindChip, layout, shortDate, SOURCE_LABELS, sourceChip } from "./common.js";
import { graphScripts } from "./day.js";
import { html, type Raw } from "./html.js";
import { icon } from "./icons.js";
import { linkSentence, linkTypeButtons } from "./links.js";

export function nodePage(opts: {
  node: NodeView;
  todayStr: string;
  pending: number;
  brief: BriefOptions;
  briefText: string;
  others: { id: number; title: string; mountain: string }[];
}): string {
  const { node: n, todayStr } = opts;
  const reaskCount = n.slots.reduce((s, x) => s + x.reasks.length, 0);
  const hero = html`
    <div class="node-hero">
      <p class="crumbs">${kindChip(n.kind)}<a href="/map#m${n.mountain.id}">${icon("mountain", 16)}${n.mountain.name}${n.mountain.namedByUser ? "" : html`<small>（仮の名前）</small>`}</a></p>
      <h1>${n.title}</h1>
      <p class="lead node-meta">
        ${n.sources.map((s) => sourceChip(s))}
        <span>最後に触れた日 ${shortDate(n.touchedOn, todayStr)}</span>
        ${reaskCount ? html`<span class="meta-again">${icon("repeat", 14)}聞き直し ${reaskCount}回</span>` : ""}
      </p>
      <div class="node-actions">
        <button type="button" class="pill star-btn" aria-pressed="${n.starred ? "true" : "false"}" data-post="/api/nodes/${n.id}/star">${icon("star", 16)}<span>${n.starred ? "星を外す" : "星を付ける"}</span></button>
        <a class="pill pill-ghost" href="#brief">${icon("copy", 16)}前提文を作る</a>
      </div>
    </div>`;

  const body = html`
<div class="node-grid">
  <div class="node-main">
    ${ownSummary(n)}
    ${n.kit.length ? kitTray(n, todayStr) : n.isTarget ? html`<p class="callout callout-muted target-note">${icon("layers")}<span>このノードは自分で組む対象です（${n.starred ? "星" : "聞き直し"}）。新しく取り込んだ部品は、未整理に入ります。</span></p>` : ""}
    <section class="slots" aria-labelledby="slots-h" data-node="${n.id}">
      <div class="slots-head">
        <h2 id="slots-h">枠</h2>
        <p>枠の問いに答えを思い浮かべてから、開けてください。</p>
        <button type="button" class="link-btn reveal-all">${icon("eye", 16)}全部開ける</button>
      </div>
      ${n.slots.map((s) => slotBlock(n, s, todayStr))}
    </section>
    ${diffBlock(n)}
  </div>
  <aside class="node-side">
    <div class="local-graph" data-focus="${n.id}" role="img" aria-label="このノードとその周り"></div>
    ${graphCaption()}
    ${linksBlock(n, opts.others)}
    ${briefBlock(n, opts.brief, opts.briefText)}
  </aside>
</div>`;
  return layout({ title: n.title, tab: "none", todayStr, hero, body, pageClass: "page-node", pending: opts.pending, scripts: graphScripts() });
}

function ownSummary(n: NodeView): Raw {
  return html`<section class="own" aria-labelledby="own-h">
  <h2 id="own-h">${icon("pen", 18)}自分の一言</h2>
  <form class="own-form" data-api="/api/nodes/${n.id}/summary" data-done="一言を保存しました">
    <label class="sr-only" for="own-text">結論を自分の言葉で1行に</label>
    <input id="own-text" name="text" value="${n.ownSummary}" maxlength="${OWN_SUMMARY_MAX}" placeholder="${n.kind === "判断" ? "結局どうするかを、自分の言葉で1行に" : "ひとことで言うと何かを、自分の言葉で1行に"}" autocomplete="off">
    <button type="submit" class="btn btn-sm btn-quiet">保存</button>
  </form>
</section>`;
}

function partMeta(p: PartView, todayStr: string): Raw {
  return html`<span class="part-meta">${SOURCE_LABELS[p.source] ?? p.source} · ${shortDate(p.createdOn, todayStr)}${p.placedBy === "user" ? " · あなたが置いた" : ""}</span>`;
}

function kitTray(n: NodeView, todayStr: string): Raw {
  return html`<section class="kit" id="kit" aria-labelledby="kit-h">
  <header class="kit-head">
    <div>
      <h2 id="kit-h">${icon("layers", 18)}未整理の部品<span class="count">${n.kit.length}</span></h2>
      <p>部品を1つ選んで、入れる枠の「ここに置く」をタップします。置き終えると、まだ聞いていない枠が分かります。</p>
    </div>
    <button type="button" class="btn btn-sm btn-quiet" data-post="/api/nodes/${n.id}/auto" data-done="AIの組み方で置きました">${icon("wand", 16)}おまかせ</button>
  </header>
  <ul class="tiles">${n.kit.map(
    (p) =>
      html`<li><button type="button" class="tile" data-part="${p.id}" aria-pressed="false"><span class="tile-text">${p.text}</span>${
        p.unverified ? html`<span class="unv">未確認</span>` : ""
      }${partMeta(p, todayStr)}</button></li>`,
  )}</ul>
</section>`;
}

function slotBlock(n: NodeView, s: SlotView, todayStr: string): Raw {
  const live = s.parts.filter((p) => !p.supersededBy);
  const isOther = s.id === "other";
  return html`<article class="slot${s.parts.length ? "" : " is-empty"}${isOther ? " is-other" : ""}" data-slot="${s.id}" id="slot-${s.id}">
  <header class="slot-head">
    <h3>${s.label}${s.required ? "" : html`<small>任意</small>`}</h3>
    ${s.ask ? html`<p class="ask">${s.ask}</p>` : ""}
    ${s.reasks.length ? html`<span class="tag tag-again" title="${s.reasks.map((r) => `${shortDate(r.onDate, todayStr)}「${r.question}」`).join("\n")}">${icon("repeat", 14)}聞き直し ${s.reasks.length}回</span>` : ""}
  </header>
  <button type="button" class="place-here" data-node="${n.id}" data-slot="${s.id}" hidden>${icon("plus", 16)}ここに置く</button>
  ${
    s.parts.length
      ? html`<button type="button" class="reveal" data-reveal="${s.id}" aria-expanded="false">${icon("eye", 18)}<span>考えてから開ける</span><span class="count">${live.length}</span></button>
  <ul class="parts" hidden>${s.parts.map(
    (p) =>
      html`<li class="part${p.supersededBy ? " is-old" : ""}${p.placedBy === "user" ? " is-user" : ""}">
      <p class="part-text">${p.supersededBy ? html`<span class="old-tag">以前</span>` : ""}${p.text}${p.unverified ? html` <span class="unv" title="AIが出典を示さずに述べたことです">未確認</span>` : ""}</p>
      <div class="part-foot">${partMeta(p, todayStr)}${
        p.supersededBy ? "" : html`<button type="button" class="part-move" data-part="${p.id}" data-has-ai="${p.aiNodeId !== null ? "1" : "0"}">${icon("swap", 14)}動かす</button>`
      }</div>
    </li>`,
  )}</ul>`
      : isOther
        ? ""
        : n.kit.length
          ? html`<p class="slot-open">空いています</p>`
          : html`<div class="unasked"><p class="unasked-label">${icon("question", 16)}まだ聞いていない</p>${
            s.nextQuestion ? html`<p class="nq">${s.nextQuestion}</p>${copyButton(s.nextQuestion, "質問をコピー", { kind: "question_copy", nodeId: n.id })}` : ""
          }</div>`
  }
  <details class="add-part">
    <summary>${icon("plus", 15)}書き足す</summary>
    <form data-api="/api/nodes/${n.id}/parts" data-extra='${JSON.stringify({ slot: s.id })}' data-done="書き足しました">
      <label class="sr-only" for="add-${s.id}">${s.label}に書き足す</label>
      <input id="add-${s.id}" name="text" maxlength="${PART_MAX}" required placeholder="${s.label}に書き足す" autocomplete="off">
      <button type="submit" class="btn btn-sm btn-quiet">追加</button>
    </form>
  </details>
</article>`;
}

function diffBlock(n: NodeView): Raw {
  const total = n.diff.same + n.diff.differ.length;
  if (total === 0) return html``;
  return html`<section class="diff" aria-labelledby="diff-h">
  <h2 id="diff-h">${icon("compare", 18)}AIの組み方と比べる</h2>
  <p>あなたが置いた部品${total}個のうち、AIと同じ枠が<b>${n.diff.same}個</b>、違う枠が<b>${n.diff.differ.length}個</b>です。</p>
  ${
    n.diff.differ.length
      ? html`<ul class="diff-list">${n.diff.differ.map(
          (d) => html`<li><p>${d.part.text}</p><p class="diff-row"><span class="you">あなた：${d.userNodeTitle ? `「${d.userNodeTitle}」の` : ""}${d.userSlotLabel}</span><span class="ai">AI：${d.aiSlotLabel}</span></p></li>`,
        )}</ul>`
      : ""
  }
</section>`;
}

function linksBlock(n: NodeView, others: { id: number; title: string; mountain: string }[]): Raw {
  const confirmed = n.edges.filter((e) => e.status === "confirmed");
  const proposed = n.edges.filter((e) => e.status === "proposed");
  const linked = new Set(n.edges.map((e) => e.otherId));
  const candidates = others.filter((o) => o.id !== n.id && !linked.has(o.id));
  return html`<section class="side-card links" id="links" aria-labelledby="links-h">
  <h2 id="links-h">${icon("link", 18)}つながり</h2>
  ${
    proposed.length
      ? html`<div class="link-cands">${proposed.map(
          (e) => html`<div class="link-cand">
      <p><span class="cand-label">AIの候補</span>${linkSentence(n.title, e.otherTitle, e.type, e.direction)}？</p>
      ${linkTypeButtons(e.id, e.type)}
    </div>`,
        )}</div>`
      : ""
  }
  ${
    confirmed.length
      ? html`<ul class="edge-list">${confirmed.map(
          (e) => html`<li>
      <a href="/nodes/${e.otherId}">${kindChip(e.otherKind)}<span>${e.otherTitle}</span></a>
      <span class="rel rel-${e.type}">${relationPhrase(e)}</span>
      <details class="retype"><summary>付け替える</summary>${linkTypeButtons(e.id, e.type, { confirmed: true })}</details>
    </li>`,
        )}</ul>`
      : proposed.length
        ? ""
        : html`<p class="muted">まだつながっていません。</p>`
  }
  ${
    candidates.length
      ? html`<details class="connect">
    <summary>${icon("plus", 15)}ほかのノードとつなぐ</summary>
    <form data-api="/api/edges" data-extra='${JSON.stringify({ a: n.id })}' data-done="つなぎました">
      <label for="connect-to">つなぐ相手</label>
      <select id="connect-to" name="b" required>${candidates.map((o) => html`<option value="${o.id}">${o.title}（${o.mountain}）</option>`)}</select>
      <fieldset class="connect-types"><legend>このノードは、相手の…</legend>
        ${LINK_TYPES.map(
          (t, i) => html`<label><input type="radio" name="type" value="${t}"${i === 0 ? html` checked` : ""}><span>${t === "前提" ? "前提" : t === "具体例" ? "具体例" : t}</span></label>`,
        )}
      </fieldset>
      <button type="submit" class="btn btn-sm btn-quiet">つなぐ</button>
    </form>
  </details>`
      : ""
  }
</section>`;
}

function briefBlock(n: NodeView, opts: BriefOptions, text: string): Raw {
  return html`<section class="side-card brief" id="brief" aria-labelledby="brief-h" data-node="${n.id}">
  <h2 id="brief-h">${icon("copy", 18)}AIに渡す前提文</h2>
  <p class="muted">次の会話の最初に貼ると、AIがここまでの整理に合わせて答えます。出す範囲を選んでください。</p>
  <fieldset class="brief-opts"><legend>入れる項目</legend>
    ${BRIEF_SECTIONS.filter((s) => opts.sections.includes(s.id)).map(
      (s) => html`<label><input type="checkbox" name="section" value="${s.id}" checked><span>${s.label}</span></label>`,
    )}
  </fieldset>
  ${
    opts.related.length
      ? html`<fieldset class="brief-opts" data-max="${MAX_RELATED}"><legend>関係するノード（${MAX_RELATED}つまで）</legend>
    ${opts.related.map(
      (r) => html`<label><input type="checkbox" name="related" value="${r.id}"${r.checked ? html` checked` : ""}><span>${r.title}<small>${r.phrase}</small></span></label>`,
    )}
  </fieldset>`
      : ""
  }
  <label class="sr-only" for="brief-text">前提文</label>
  <textarea id="brief-text" class="brief-text" readonly rows="10">${text}</textarea>
  <button type="button" class="btn btn-primary btn-block copy-btn" data-copy-from="#brief-text" data-event="brief_copy" data-node="${n.id}">${icon("copy", 18)}<span>前提文をコピー</span></button>
</section>`;
}
