import { addDays } from "../config.js";
import type { DayConversation, DayNode } from "../repo/read.js";
import { copyButton, emptyState, formatDate, formatTime, graphCaption, kindChip, layout, shortDate, sourceChip, weekdayName } from "./common.js";
import { html, type Raw } from "./html.js";
import { icon } from "./icons.js";
import { linkSentence, linkTypeButtons } from "./links.js";

/** 今日、どのノードの何が増え、何が変わったか */
export function dayPage(opts: { date: string; todayStr: string; conversations: DayConversation[]; pending: number; notice?: string }): string {
  const { date, todayStr, conversations } = opts;
  const isToday = date === todayStr;
  const otherYear = date.slice(0, 4) !== todayStr.slice(0, 4);
  const prev = addDays(date, -1);
  const next = addDays(date, 1);

  const hero = html`
    <div class="day-hero">
      <div class="day-title">
        <h1>${formatDate(date, otherYear, false)}<span class="weekday">${weekdayName(date)}</span>${isToday ? html`<span class="today-chip">今日</span>` : ""}</h1>
        <p class="lead">${daySummary(conversations)}</p>
      </div>
      <nav class="day-nav" aria-label="日付の移動">
        <a class="round" href="/day/${prev}" rel="prev" aria-label="前日（${formatDate(prev)}）" title="前日">${icon("arrowLeft")}</a>
        ${isToday ? "" : html`<a class="pill" href="/day/${todayStr}">${icon("calendar", 16)}今日へ</a>`}
        <a class="round" href="/day/${next}" rel="next" aria-label="翌日（${formatDate(next)}）" title="翌日">${icon("arrowRight")}</a>
      </nav>
    </div>`;

  const body = html`
${opts.notice ? html`<div class="callout callout-info" role="status">${icon("info")}<p>${opts.notice}</p></div>` : ""}
${
  conversations.length === 0
    ? emptyState("この日に取り込んだ会話はありません", "AIとの会話を貼り付けると、どのノードの何が増えたかがここに並びます。")
    : conversations.map((c) => conversationSection(c, todayStr))
}`;
  return layout({ title: formatDate(date, otherYear), tab: "day", todayStr, hero, body, pageClass: "page-day", pending: opts.pending, scripts: graphScripts() });
}

export function graphScripts(): string[] {
  return ["/static/vendor/cytoscape.min.js", "/static/graph.js"];
}

function daySummary(conversations: DayConversation[]): string {
  if (conversations.length === 0) return "この日はまだ何も取り込んでいません。";
  const nodes = new Set(conversations.flatMap((c) => c.nodes.map((n) => n.id))).size;
  const parts = conversations.reduce((s, c) => s + c.nodes.reduce((t, n) => t + n.added.length + n.kitAdded.length, 0), 0);
  const reasks = conversations.reduce((s, c) => s + c.nodes.reduce((t, n) => t + n.reasks.length, 0), 0);
  if (nodes === 0) return `${conversations.length}件の会話を取り込みました。残す部品はありませんでした。`;
  return `${conversations.length}件の会話から、${nodes}つのノードに部品が${parts}個。${reasks ? `聞き直しが${reasks}件。` : ""}`;
}

function conversationSection(c: DayConversation, todayStr: string): Raw {
  const time = formatTime(c.createdAt);
  return html`
<section class="conv${c.flaggedWrong ? " is-flagged" : ""}" id="c${c.id}" aria-labelledby="t${c.id}">
  <div class="conv-side">
    <header class="conv-head">
      <div class="conv-meta">
        ${sourceChip(c.source)}
        ${time ? html`<time datetime="${c.createdAt}">${time} に取り込み</time>` : ""}
        <span class="num" title="会話の番号">#${c.id}</span>
      </div>
      <h2 id="t${c.id}">${c.title}</h2>
      <p class="flagged-note">${icon("flag", 16)}違うと印を付けたまとめです</p>
    </header>
    ${c.realQuestion ? html`<div class="realq"><p class="eyebrow">${icon("lightbulb", 16)}本当の問い</p><p class="realq-text">${c.realQuestion}</p></div>` : ""}
    ${c.shift ? html`<div class="shift"><p class="eyebrow">${icon("swap", 16)}考えが変わった点</p><p>${c.shift}</p></div>` : ""}
    ${
      c.truncated
        ? html`<div class="callout callout-muted">${icon("scissors")}<p>会話が長かったため、古い側を省き、新しい側の約${Math.round(c.keptRatio * 100)}%でまとめました。</p></div>`
        : ""
    }
    ${c.nodes.length ? html`<div class="local-graph" data-focus="${c.nodes.map((n) => n.id).join(",")}" role="img" aria-label="この会話で触れたノードとその周り"></div>${graphCaption()}` : ""}
    <footer class="conv-foot">
      <button type="button" class="flag-btn" data-post="/api/conversations/${c.id}/flag" aria-pressed="${c.flaggedWrong ? "true" : "false"}">${icon("flag", 16)}<span>${
        c.flaggedWrong ? "印を外す" : "このまとめは違う"
      }</span></button>
    </footer>
  </div>
  <div class="conv-main">
    ${
      c.nodes.length
        ? html`<ol class="touched">${c.nodes.map((n) => touchedNode(n, todayStr))}</ol>`
        : html`<p class="deck-empty">この会話から残す部品はありませんでした。翻訳や文章の手直しなどの依頼からは、部品を作りません。</p>`
    }
  </div>
</section>`;
}

function touchedNode(n: DayNode, todayStr: string): Raw {
  return html`
<li class="tnode${n.isTarget ? " is-target" : ""}">
  <header class="tnode-head">
    <div class="tnode-tags">
      ${kindChip(n.kind)}
      ${n.isNew ? html`<span class="tag tag-new">${icon("sparkle", 14)}新しいノード</span>` : ""}
      ${n.reasks.length ? html`<span class="tag tag-again">${icon("repeat", 14)}聞き直し</span>` : ""}
      ${n.starred ? html`<span class="tag tag-star">${icon("star", 14)}星</span>` : ""}
    </div>
    <h3><a href="/nodes/${n.id}">${n.title}</a></h3>
  </header>
  ${
    n.reasks.length
      ? html`<ul class="delta">${n.reasks.map(
          (r) =>
            html`<li class="d-reask">${icon("repeat", 16)}<span><span class="d-slot">${r.slotLabel}</span>${
              r.firstOn ? html`${shortDate(r.firstOn, todayStr)}にも聞いています` : "前にも聞いています"
            }<span class="d-q">「${r.question}」</span></span></li>`,
        )}</ul>`
      : ""
  }
  ${
    n.added.length || n.changed.length
      ? html`<ul class="delta">
    ${n.changed.map(
      (d) =>
        html`<li class="d-change"><span class="d-mark" aria-label="変わった">${icon("swap", 15)}</span><span class="d-slot">${d.slotLabel}</span><span class="d-text"><s>${d.before}</s> → ${d.after}</span></li>`,
    )}
    ${n.added
      .filter((a) => !n.changed.some((c) => c.after === a.text))
      .map(
        (a) =>
          html`<li class="d-add"><span class="d-mark" aria-label="増えた">${icon("plus", 15)}</span><span class="d-slot">${a.slotLabel}</span><span class="d-text">${a.text}${
            a.unverified ? html` <span class="unv">未確認</span>` : ""
          }</span></li>`,
      )}
  </ul>`
      : ""
  }
  ${
    n.kitAdded.length
      ? html`<div class="kit-note">
    <p>${n.becameTarget ? html`<b>聞き直したので、このノードは自分で組む対象になりました。</b>` : ""}${n.kitAdded.length}個の部品が未整理に入りました。${
      n.kitNow ? html`入れる枠は、あなたが決めます。` : "もう全部置きました。"
    }</p>
    <ul class="chips">${n.kitAdded.map((p) => html`<li>${p.text}${p.unverified ? html` <span class="unv">未確認</span>` : ""}</li>`)}</ul>
    ${n.kitNow ? html`<a class="btn btn-sm btn-primary" href="/nodes/${n.id}#kit">${icon("layers", 16)}自分で組む（残り${n.kitNow}個）</a>` : ""}
  </div>`
      : n.becameTarget
        ? html`<div class="kit-note"><p><b>聞き直したので、このノードは自分で組む対象になりました。</b>AIが置いた部品を未整理に戻しました。</p><a class="btn btn-sm btn-primary" href="/nodes/${n.id}#kit">${icon("layers", 16)}自分で組む</a></div>`
        : ""
  }
  ${
    n.empty.length
      ? html`<details class="unasked-list">
    <summary>${icon("question", 16)}まだ聞いていない枠 ${n.empty.length}つ</summary>
    <ul>${n.empty.map(
      (e) =>
        html`<li><span class="d-slot${e.required ? " is-required" : ""}">${e.slotLabel}</span>${
          e.question ? html`<span class="nq">${e.question}</span>${copyButton(e.question, "コピー", { kind: "question_copy", nodeId: n.id })}` : html`<span class="nq muted">（質問の案はまだありません）</span>`
        }</li>`,
    )}</ul>
  </details>`
      : ""
  }
  ${
    n.links.filter((l) => l.status === "proposed").length
      ? html`<div class="link-cands">${n.links
          .filter((l) => l.status === "proposed")
          .map(
            (l) => html`<div class="link-cand">
      <p>${icon("link", 16)}<span>${linkSentence(n.title, l.otherTitle, l.type, l.direction)}？</span></p>
      ${linkTypeButtons(l.edgeId, l.type)}
    </div>`,
          )}</div>`
      : ""
  }
</li>`;
}
