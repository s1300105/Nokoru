import { addDays } from "../config.js";
import type { DayConversation, DayItem } from "../repo.js";
import { html, type Raw } from "./html.js";
import { icon, logo, type IconName } from "./icons.js";

const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];

export function formatDate(date: string, withYear = false, withWeekday = true): string {
  const d = new Date(`${date}T00:00:00Z`);
  const md = `${d.getUTCMonth() + 1}月${d.getUTCDate()}日${withWeekday ? `（${WEEKDAYS[d.getUTCDay()]}）` : ""}`;
  return withYear ? `${d.getUTCFullYear()}年${md}` : md;
}

function weekdayName(date: string): string {
  return `${WEEKDAYS[new Date(`${date}T00:00:00Z`).getUTCDay()]}曜日`;
}

function formatTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

const SOURCE_LABELS: Record<string, string> = {
  claude: "Claude",
  chatgpt: "ChatGPT",
  gemini: "Gemini",
  other: "その他のAI",
};

type Tab = "ingest" | "day" | "none";

function layout(opts: { title: string; tab: Tab; todayStr: string; hero: Raw; body: Raw; pageClass: string }): string {
  const { title, tab, todayStr } = opts;
  return html`<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#23338c" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#121a52" media="(prefers-color-scheme: dark)">
<title>${title} | Nokoru</title>
<link rel="icon" href="/static/favicon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/static/apple-touch-icon.png">
<link rel="stylesheet" href="/static/fonts/zen-kaku-gothic-new/700.css">
<link rel="stylesheet" href="/static/app.css">
</head>
<body class="${opts.pageClass}">
<div class="band">
  <header class="site">
    <a class="brand" href="/" aria-label="Nokoru トップ">${logo(34)}<span>Nokoru</span></a>
    <nav class="tabs" aria-label="メニュー">
      <a href="/ingest"${tab === "ingest" ? html` aria-current="page"` : ""}>${icon("paste", 18)}<span>取り込む</span></a>
      <a href="/day/${todayStr}"${tab === "day" ? html` aria-current="page"` : ""}>${icon("cards", 18)}<span>まとめ</span></a>
    </nav>
  </header>
  <div class="hero">${opts.hero}</div>
</div>
<main class="content">
${opts.body}
</main>
<div class="toasts" aria-live="polite"></div>
<script src="/static/app.js" defer></script>
</body>
</html>`.value;
}

// ── 取り込み ──────────────────────────────────────────

export function ingestPage(opts: { todayStr: string; text?: string; error?: string }): string {
  const hero = html`
    <h1>会話を取り込む</h1>
    <p class="lead">AIとの会話を画面ごとコピーして、そのまま貼り付けてください。サイドバーやボタンの文字が混じっていてもかまいません。</p>`;
  const body = html`
<form method="post" action="/ingest" class="paste" id="ingest-form">
  ${opts.error ? html`<div class="callout callout-error" role="alert">${icon("alert")}<p>${opts.error}</p></div>` : ""}
  <div class="paste-card">
    <div class="progress" hidden><span></span></div>
    <label for="paste-text" class="sr-only">会話のテキスト</label>
    <textarea id="paste-text" name="text" rows="14" required placeholder="ここに会話を貼り付け">${opts.text ?? ""}</textarea>
    <div class="paste-foot">
      <p class="privacy">${icon("lock", 16)}<span>会話の原文は保存しません。まとめだけを残します。</span></p>
      <button type="submit" class="btn btn-primary"><span class="spinner" aria-hidden="true"></span><span class="label">まとめる</span></button>
    </div>
  </div>
  <p class="status" role="status" hidden>要約エンジンが会話を読んでいます。数十秒かかることがあります。</p>
</form>`;
  return layout({ title: "会話を取り込む", tab: "ingest", todayStr: opts.todayStr, hero, body, pageClass: "page-ingest" });
}

// ── まとめ（日付別） ──────────────────────────────────

export function dayPage(opts: {
  date: string;
  todayStr: string;
  conversations: DayConversation[];
  notice?: string;
}): string {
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
    ? emptyState("この日に取り込んだ会話はありません", "AIとの会話を貼り付けると、ここに質問のカードが並びます。")
    : conversations.map((c) => conversationSection(c, date))
}`;
  return layout({ title: formatDate(date, otherYear), tab: "day", todayStr, hero, body, pageClass: "page-day" });
}

function daySummary(conversations: DayConversation[]): string {
  if (conversations.length === 0) return "この日はまだ何も取り込んでいません。";
  const questions = conversations.reduce((n, c) => n + c.items.length, 0);
  const repeats = conversations.reduce((n, c) => n + c.items.filter((i) => i.kind === "repeat").length, 0);
  if (questions === 0) return `${conversations.length}件の会話を取り込みました。残す質問はありませんでした。`;
  return `${conversations.length}件の会話から${questions}問${repeats ? `。うち${repeats}問は前にも聞いた質問です` : ""}。`;
}

function conversationSection(c: DayConversation, date: string): Raw {
  const time = formatTime(c.createdAt);
  return html`
<section class="conv${c.flaggedWrong ? " is-flagged" : ""}" id="c${c.id}" aria-labelledby="t${c.id}">
  <header class="conv-head">
    <div class="conv-meta">
      <span class="source source-${c.source}"><i></i>${SOURCE_LABELS[c.source] ?? c.source}</span>
      ${time ? html`<time datetime="${c.createdAt}">${time} に取り込み</time>` : ""}
      <span class="num" title="まとめの番号">#${c.id}</span>
    </div>
    <h2 id="t${c.id}">${c.title}</h2>
    <p class="flagged-note">${icon("flag", 16)}違うと印を付けたまとめです</p>
  </header>
  ${
    c.truncated
      ? html`<div class="callout callout-muted conv-trunc">${icon("scissors")}<p>会話が長かったため、古い側を省き、新しい側の約${Math.round(c.keptRatio * 100)}%でまとめました。</p></div>`
      : ""
  }
  <div class="conv-deck">
    ${
      c.items.length
        ? html`<ol class="deck">${c.items.map((it) => card(it, date))}</ol>`
        : html`<p class="deck-empty">この会話には、残す質問はありませんでした。翻訳や文章の手直しなどの依頼は、質問に数えていません。</p>`
    }
  </div>
  ${
    c.claims.length || c.nextStep
      ? html`<div class="conv-notes">
    ${
      c.claims.length
        ? html`<section class="note note-claims">
      <h3>${icon("alert", 18)}未確認の主張</h3>
      <p class="note-sub">AIが出典を示さずに述べたことです。大事なら確かめてください。</p>
      <ul>${c.claims.map((cl) => html`<li>${cl.claim}</li>`)}</ul>
    </section>`
        : ""
    }
    ${
      c.nextStep
        ? html`<section class="note note-next">
      <h3>${icon("next", 18)}次の一歩</h3>
      <p>${c.nextStep}</p>
    </section>`
        : ""
    }
  </div>`
      : ""
  }
  <footer class="conv-foot">
    <button type="button" class="flag-btn" data-cid="${c.id}" aria-pressed="${c.flaggedWrong ? "true" : "false"}">${icon("flag", 16)}<span>${
      c.flaggedWrong ? "印を外す" : "このまとめは違う"
    }</span></button>
  </footer>
</section>`;
}

function card(it: DayItem, date: string): Raw {
  const again = it.kind === "repeat";
  const firstOn = formatDate(it.firstOn, it.firstOn.slice(0, 4) !== date.slice(0, 4), false);
  return html`
<li class="card${again ? " is-again" : ""}" data-qid="${it.questionId}">
  <span class="hole" aria-hidden="true"></span>
  <svg class="ring" viewBox="0 0 48 48" aria-hidden="true" focusable="false"><path d="M40 24A20 20 0 1 0 17 43.8"/></svg>
  <div class="card-body">
    ${
      again || !it.resolved
        ? html`<p class="tags">${again ? html`<span class="tag tag-again">${icon("repeat", 14)}前にも聞いた（初回 ${firstOn}）</span>` : ""}${
            !it.resolved ? html`<span class="tag tag-open">${icon("question", 14)}未解決</span>` : ""
          }</p>`
        : ""
    }
    <h3 class="q">${it.question}</h3>
    <button type="button" class="reveal">${icon("eye", 18)}<span>思い出してから、答えを見る</span></button>
    <div class="answer" hidden>
      <p class="a"><span class="a-label">答え</span>${it.answer}</p>
      ${it.concepts.length ? html`<ul class="concepts" aria-label="概念">${it.concepts.map((n) => html`<li>${n}</li>`)}</ul>` : ""}
      <div class="grade" role="group" aria-label="思い出せましたか">
        <p class="grade-q">思い出せましたか？</p>
        <button type="button" class="g-yes" data-result="remembered">${icon("check", 18)}覚えていた</button>
        <button type="button" class="g-no" data-result="forgot">${icon("x", 18)}忘れていた</button>
      </div>
    </div>
  </div>
</li>`;
}

function emptyState(
  title: string,
  text: string,
  link: { href: string; label: string; icon: IconName } = { href: "/ingest", label: "会話を取り込む", icon: "paste" },
): Raw {
  return html`
<div class="empty">
  <svg class="empty-art" viewBox="0 0 240 150" aria-hidden="true">
    <rect x="70" y="22" width="140" height="92" rx="12" class="e-back"/>
    <rect x="40" y="40" width="150" height="98" rx="12" class="e-card"/>
    <circle cx="58" cy="64" r="7" class="e-hole"/>
    <path d="M58 43a21 21 0 1 0 0 42" class="e-ring"/>
    <rect x="84" y="70" width="80" height="9" rx="4.5" class="e-line"/>
    <rect x="84" y="88" width="56" height="9" rx="4.5" class="e-line"/>
  </svg>
  <h2>${title}</h2>
  <p>${text}</p>
  <a class="btn btn-primary" href="${link.href}">${icon(link.icon, 18)}<span class="label">${link.label}</span></a>
</div>`;
}

export function notFoundPage(todayStr: string): string {
  const hero = html`<h1>ページが見つかりません</h1>`;
  const body = emptyState("お探しのページはありません", "URLが正しいか確かめてください。", {
    href: `/day/${todayStr}`,
    label: "今日のまとめへ",
    icon: "cards",
  });
  return layout({ title: "ページが見つかりません", tab: "none", todayStr, hero, body, pageClass: "page-404" });
}
