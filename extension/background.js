// ボタンを押したとき：開いているページから会話を読み取り、Wakeline に送る。
// 文を選んでいれば、選んだ文だけを送る。
// 表示する文は _locales/（英語・日本語）にあり、ブラウザの表示言語のものが使われる（どちらでもなければ英語）。
// Wakeline からの返事（失敗の説明）は、Wakeline で選んだ言語で返ってくる。
const msg = (name, value) => chrome.i18n.getMessage(name, value === undefined ? undefined : [String(value)]);

const DEFAULTS = { base: "http://localhost:3000", key: "" };

// ページの中で動く。外の変数は使えない
function extract() {
  const clean = (el) => (el.innerText || "").replace(/\n{3,}/g, "\n\n").trim();
  // 入れ子で両方に当たったときは外側だけ残す
  const outer = (els) => els.filter((el) => !els.some((o) => o !== el && o.contains(el)));
  const host = location.hostname;
  let ai = "AI";
  let turns = [];
  if (host.endsWith("chatgpt.com")) {
    ai = "ChatGPT";
    turns = outer([...document.querySelectorAll("[data-message-author-role]")]).map((el) => ({
      role: el.getAttribute("data-message-author-role") === "user" ? "user" : "ai",
      text: clean(el),
    }));
  } else if (host.endsWith("claude.ai")) {
    ai = "Claude";
    const els = outer([...document.querySelectorAll('[data-testid="user-message"], .font-claude-response, .font-claude-message')]);
    turns = els.map((el) => ({ role: el.matches('[data-testid="user-message"]') ? "user" : "ai", text: clean(el) }));
  } else if (host.endsWith("gemini.google.com")) {
    ai = "Gemini";
    turns = outer([...document.querySelectorAll("user-query, model-response")]).map((el) => ({
      role: el.tagName.toLowerCase() === "user-query" ? "user" : "ai",
      text: clean(el),
    }));
  }
  turns = turns.filter((t) => t.text);
  const sel = String(window.getSelection() || "").trim();
  return { title: document.title, url: location.href, ai, turns: sel ? [] : turns, text: sel };
}

// 入れたとき：送り先と鍵を入れる設定を開く
chrome.runtime.onInstalled.addListener((d) => {
  if (d.reason === "install") chrome.runtime.openOptionsPage();
});

async function badge(tabId, text, color) {
  await chrome.action.setBadgeBackgroundColor({ color, tabId });
  await chrome.action.setBadgeText({ text, tabId });
  if (text !== "…") setTimeout(() => chrome.action.setBadgeText({ text: "", tabId }), 4000);
}

chrome.action.onClicked.addListener(async (tab) => {
  const tabId = tab.id;
  await badge(tabId, "…", "#6b645a");
  try {
    const [res] = await chrome.scripting.executeScript({ target: { tabId }, func: extract });
    const got = res && res.result;
    if (!got || (!got.turns.length && !got.text)) {
      await badge(tabId, "0", "#b3261e");
      await chrome.action.setTitle({ tabId, title: msg("nothing") });
      return;
    }
    const { base, key } = await chrome.storage.sync.get(DEFAULTS);
    const r = await fetch(`${base.replace(/\/+$/, "")}/api/convs/capture`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(key ? { authorization: `Bearer ${key}` } : {}) },
      body: JSON.stringify(got.turns.length ? { turns: got.turns, title: got.title, url: got.url, ai: got.ai } : { text: got.text, title: got.title, ai: got.ai }),
    });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(body.error || msg("sendFailed", r.status));
    const what = body.status === "duplicate" ? msg("dup") : body.status === "extended" ? msg("extended", body.added) : msg("added");
    await badge(tabId, "OK", "#2e6b3a");
    await chrome.action.setTitle({ tabId, title: msg("done", what) });
  } catch (e) {
    await badge(tabId, "!", "#b3261e");
    await chrome.action.setTitle({ tabId, title: msg("failed", e.message || e) });
  }
});
