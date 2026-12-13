const DEFAULTS = { base: "http://localhost:3000", key: "" };
const $ = (id) => document.getElementById(id);
// 文を、ブラウザの表示言語のものにする
document.documentElement.lang = chrome.i18n.getMessage("@@ui_locale").replace("_", "-");
document.title = chrome.i18n.getMessage("optionsTitle");
for (const el of document.querySelectorAll("[data-msg]")) el.textContent = chrome.i18n.getMessage(el.dataset.msg);
chrome.storage.sync.get(DEFAULTS).then((v) => {
  $("base").value = v.base;
  $("key").value = v.key;
});
$("save").addEventListener("click", async () => {
  await chrome.storage.sync.set({ base: $("base").value.trim() || DEFAULTS.base, key: $("key").value.trim() });
  $("ok").hidden = false;
  setTimeout(() => ($("ok").hidden = true), 2000);
});
