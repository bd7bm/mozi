/* 木子时光 Service Worker（单文件版）：Web Push 通知 + 页面缓存优先秒开。
   缓存名带版本号，部署新版后后台更新缓存，下次打开即新版（SWR）。 */
const CACHE = "muzi-2026.12.12.30";
self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(["./", "index.html"])).catch(() => {}).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => e.waitUntil(
  caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith("muzi-") && k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim())));
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== self.location.origin) return;
  const isPage = e.request.mode === "navigate" || /\/(index\.html)?$/.test(url.pathname);
  if (!isPage) return;
  // 缓存优先秒开 + 后台拉新版更新缓存
  e.respondWith(caches.match("index.html", { ignoreSearch: true }).then((hit) => {
    const net = fetch(e.request).then((res) => {
      if (res && res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put("index.html", copy)); }
      return res;
    }).catch(() => hit);
    return hit || net;
  }));
});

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
