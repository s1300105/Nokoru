// Wakeline をスマホにインストールし、「共有」から受け取れるようにするためのもの。
// 何もためず、いつもネットから読む。
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", () => {});
