import { html, type Raw } from "./html.js";
import { icon, logo, type IconName } from "./icons.js";

const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];

export function formatDate(date: string, withYear = false, withWeekday = true): string {
  const d = new Date(`${date}T00:00:00Z`);
  const md = `${d.getUTCMonth() + 1}月${d.getUTCDate()}日${withWeekday ? `（${WEEKDAYS[d.getUTCDay()]}）` : ""}`;
  return withYear ? `${d.getUTCFullYear()}年${md}` : md;
}

/** 今日から見た日付の短い書き方（年が違えば年も付ける） */
export function shortDate(date: string, todayStr: string): string {
  return formatDate(date, date.slice(0, 4) !== todayStr.slice(0, 4), false);
}

export function weekdayName(date: string): string {
  return `${WEEKDAYS[new Date(`${date}T00:00:00Z`).getUTCDay()]}曜日`;
}

export function formatTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export const SOURCE_LABELS: Record<string, string> = {
  claude: "Claude",
  chatgpt: "ChatGPT",
  gemini: "Gemini",
  other: "その他のAI",
  self: "自分",
};

export function sourceChip(source: string): Raw {
  return html`<span class="source source-${source}"><i></i>${SOURCE_LABELS[source] ?? source}</span>`;
}

/** 型の印（判断・概念で色を分ける） */
export function kindChip(kind: string): Raw {
  return html`<span class="kind kind-${kind === "判断" ? "decision" : kind === "概念" ? "concept" : "other"}">${kind}</span>`;
}

export type Tab = "ingest" | "day" | "organize" | "map" | "none";

export function layout(opts: {
  title: string;
  tab: Tab;
  todayStr: string;
  hero: Raw;
  body: Raw;
  pageClass: string;
  /** 整理を待っているものの数（タブに出す） */
  pending: number;
  scripts?: string[];
}): string {
  const { tab, todayStr } = opts;
  const tabLink = (t: Tab, href: string, name: IconName, label: string, badge?: number) =>
    html`<a href="${href}"${tab === t ? html` aria-current="page"` : ""}>${icon(name, 18)}<span>${label}</span>${
      badge ? html`<b class="badge" aria-label="${badge}件">${badge > 99 ? "99+" : badge}</b>` : ""
    }</a>`;
  return html`<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#23338c" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#121a52" media="(prefers-color-scheme: dark)">
<title>${opts.title} | Nokoru</title>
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
      ${tabLink("ingest", "/ingest", "paste", "取り込む")}
      ${tabLink("day", `/day/${todayStr}`, "calendar", "今日")}
      ${tabLink("organize", "/organize", "layers", "整理", opts.pending)}
      ${tabLink("map", "/map", "map", "地図")}
    </nav>
  </header>
  <div class="hero">${opts.hero}</div>
</div>
<main class="content">
${opts.body}
</main>
<div class="toasts" aria-live="polite"></div>
${(opts.scripts ?? []).map((s) => html`<script src="${s}" defer></script>\n`)}<script src="/static/app.js" defer></script>
</body>
</html>`.value;
}

export function emptyState(
  title: string,
  text: string,
  link: { href: string; label: string; icon: IconName } | null = { href: "/ingest", label: "会話を取り込む", icon: "paste" },
): Raw {
  return html`
<div class="empty">
  <svg class="empty-art" viewBox="0 0 240 150" aria-hidden="true">
    <path d="M70 48 168 36M70 48l34 64M168 36l-64 76" class="e-line"/>
    <circle cx="70" cy="48" r="18" class="e-node"/>
    <circle cx="168" cy="36" r="14" class="e-node"/>
    <circle cx="104" cy="112" r="22" class="e-node e-hot"/>
    <circle cx="196" cy="110" r="10" class="e-ghost"/>
  </svg>
  <h2>${title}</h2>
  <p>${text}</p>
  ${link ? html`<a class="btn btn-primary" href="${link.href}">${icon(link.icon, 18)}<span class="label">${link.label}</span></a>` : ""}
</div>`;
}

/** 文面をコピーするボタン（data-copy の文面をクリップボードへ） */
export function copyButton(text: string, label: string, event?: { kind: string; nodeId?: number }): Raw {
  return html`<button type="button" class="copy-btn" data-copy="${text}"${
    event ? html` data-event="${event.kind}" data-node="${event.nodeId ?? ""}"` : ""
  }>${icon("copy", 16)}<span>${label}</span></button>`;
}

/** 小さな地図の凡例（色・輪・形の意味） */
export function graphCaption(): Raw {
  return html`<p class="graph-caption">色が濃いほど最近触れたノード・朱の輪は聞き直し・◆は判断、●は概念。点線は確かめていない線です。</p>`;
}
