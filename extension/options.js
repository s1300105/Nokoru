const DEFAULTS = { base: "http://localhost:3000", member: "" };
const $ = (id) => document.getElementById(id);
chrome.storage.sync.get(DEFAULTS).then((v) => {
  $("base").value = v.base;
  $("member").value = v.member;
});
$("save").addEventListener("click", async () => {
  await chrome.storage.sync.set({ base: $("base").value.trim() || DEFAULTS.base, member: $("member").value.trim() });
  $("ok").hidden = false;
  setTimeout(() => ($("ok").hidden = true), 2000);
});
