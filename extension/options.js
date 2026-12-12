const DEFAULTS = { base: "http://localhost:3000", key: "" };
const $ = (id) => document.getElementById(id);
chrome.storage.sync.get(DEFAULTS).then((v) => {
  $("base").value = v.base;
  $("key").value = v.key;
});
$("save").addEventListener("click", async () => {
  await chrome.storage.sync.set({ base: $("base").value.trim() || DEFAULTS.base, key: $("key").value.trim() });
  $("ok").hidden = false;
  setTimeout(() => ($("ok").hidden = true), 2000);
});
