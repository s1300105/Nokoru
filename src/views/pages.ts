import { addDays } from "../config.js";
import type { DayConversation, DayItem } from "../repo.js";
import { html, raw, type Raw } from "./html.js";

const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];

export function formatDate(date: string, withYear = false, withWeekday = true): string {
  const d = new Date(`${date}T00:00:00Z`);
  const md = `${d.getUTCMonth() + 1}月${d.getUTCDate()}日${withWeekday ? `（${WEEKDAYS[d.getUTCDay()]}）` : ""}`;
  return withYear ? `${d.getUTCFullYear()}年${md}` : md;
}

const SOURCE_LABELS: Record<string, string> = {
  claude: "Claude",
  chatgpt: "ChatGPT",
  gemini: "Gemini",
  other: "その他のAI",
};

function layout(title: string, active: "ingest" | "day", body: Raw, todayStr: string): string {
  return html`<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} - Nokoru</title>
<link rel="stylesheet" href="/static/app.css">
</head>
<body>
<header class="site">
  <a class="brand" href="/">Nokoru</a>
  <nav>
    <a href="/ingest" class="${active === "ingest" ? "on" : ""}">取り込む</a>
    <a href="/day/${todayStr}" class="${active === "day" ? "on" : ""}">まとめ</a>
  </nav>
</header>
<main>
${body}
</main>
<script src="/static/app.js" defer></script>
</body>
</html>`.value;
}

export function ingestPage(opts: { todayStr: string; text?: string; error?: string }): string {
  const body = html`
<form method="post" action="/ingest" class="ingest" id="ingest-form">
  ${opts.error ? html`<p class="error" role="alert">${opts.error}</p>` : ""}
  <textarea name="text" rows="16" required placeholder="AIとの会話をここに貼り付け" aria-label="会話のテキスト">${opts.text ?? ""}</textarea>
  <button type="submit" class="primary">まとめる</button>
  <p class="status" hidden>まとめています…（数十秒かかることがあります）</p>
</form>`;
  return layout("取り込む", "ingest", body, opts.todayStr);
}

export function dayPage(opts: {
  date: string;
  todayStr: string;
  conversations: DayConversation[];
  notice?: string;
}): string {
  const { date, todayStr, conversations } = opts;
  const body = html`
<nav class="daynav">
  <a href="/day/${addDays(date, -1)}" rel="prev">← 前日</a>
  <h1>${formatDate(date, date.slice(0, 4) !== todayStr.slice(0, 4))}</h1>
  <a href="/day/${addDays(date, 1)}" rel="next">翌日 →</a>
</nav>
${date !== todayStr ? html`<p class="center"><a href="/day/${todayStr}">今日へ</a></p>` : ""}
${opts.notice ? html`<p class="notice" role="status">${opts.notice}</p>` : ""}
${
  conversations.length === 0
    ? html`<p class="empty">この日に取り込んだ会話はありません。</p>`
    : conversations.map((c) => conversationCard(c, date))
}`;
  return layout(formatDate(date), "day", body, todayStr);
}

function conversationCard(c: DayConversation, date: string): Raw {
  return html`
<article class="conv${c.flaggedWrong ? " flagged" : ""}" id="c${c.id}">
  <header>
    <h2>${c.title}</h2>
    <p class="meta">${SOURCE_LABELS[c.source] ?? c.source} · #${c.id}</p>
  </header>
  ${
    c.truncated
      ? html`<p class="warn">会話が長かったため、古い側を省き、新しい側の約${Math.round(c.keptRatio * 100)}%だけでまとめました。</p>`
      : ""
  }
  ${
    c.items.length
      ? html`<ol class="items">${c.items.map((it) => itemCard(it, date))}</ol>`
      : html`<p class="muted">この会話には、残す質問はありませんでした。</p>`
  }
  ${
    c.claims.length
      ? html`<section class="claims">
    <h3>未確認の主張</h3>
    <ul>${c.claims.map((cl) => html`<li>${cl.claim}</li>`)}</ul>
  </section>`
      : ""
  }
  ${
    c.nextStep
      ? html`<section class="next">
    <h3>次の一歩</h3>
    <p>${c.nextStep}</p>
  </section>`
      : ""
  }
  <footer>
    <button type="button" class="flag" data-cid="${c.id}" aria-pressed="${c.flaggedWrong ? "true" : "false"}">${
      c.flaggedWrong ? "「違う」の印を外す" : "このまとめは違う"
    }</button>
  </footer>
</article>`;
}

function itemCard(it: DayItem, date: string): Raw {
  const again = it.kind === "repeat";
  return html`
<li class="card${again ? " again" : ""}" data-qid="${it.questionId}">
  ${
    again || !it.resolved
      ? html`<p class="badges">${again ? html`<span class="badge again">前にも聞いた（初回 ${formatDate(it.firstOn, it.firstOn.slice(0, 4) !== date.slice(0, 4), false)}）</span>` : ""}${!it.resolved ? html`<span class="badge open">未解決</span>` : ""}</p>`
      : ""
  }
  <h3 class="q">${it.question}</h3>
  <button type="button" class="reveal">答えを見る</button>
  <div class="answer" hidden>
    <p>${it.answer}</p>
    ${it.concepts.length ? html`<p class="concepts">${it.concepts.map((n) => html`<span class="chip">${n}</span>`)}</p>` : ""}
    <div class="grade">
      <button type="button" data-result="remembered">覚えていた</button>
      <button type="button" data-result="forgot">忘れていた</button>
    </div>
  </div>
</li>`;
}

export function notFoundPage(todayStr: string): string {
  return layout("見つかりません", "day", html`<p class="empty">ページが見つかりません。</p>`, todayStr);
}

export { raw };
