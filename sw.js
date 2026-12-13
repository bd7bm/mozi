/* 木子时光 Service Worker（单文件版）：只做 Web Push 来电/消息通知。
   不缓存页面，避免旧壳停加载；页面永远走网络拿最新版。 */
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

self.addEventListener("push", (e) => {
  let title = "木子时光";
  let body = "有新的提醒，点开看看 ♡";
  let url = "./";
  try {
    const d = e.data ? e.data.json() : {};
    title = d.title || title;
    body = d.body || d.text || body;
    url = d.url || url;
  } catch {
    if (e.data) body = e.data.text() || body;
  }
  const isCall = title.includes("来电");
  e.waitUntil(
    self.registration.showNotification(title, {
      body,
      icon: "icon-192.png",
      badge: "icon-192.png",
      lang: "zh-CN",
      tag: isCall ? "muzi-call" : "muzi-notice",
      renotify: true,
      requireInteraction: isCall,
      vibrate: isCall ? [300, 150, 300, 150, 300] : [120],
      data: { url },
    }),
  );
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || "./", self.registration.scope).href;
  e.waitUntil(
    clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
      for (const c of list) {
        if ("focus" in c) { c.navigate(url); return c.focus(); }
      }
      return clients.openWindow(url);
    }),
  );
});
