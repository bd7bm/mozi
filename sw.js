/* 木子时光 Service Worker：离线壳 + Web Push。
   策略：
   - 导航：网络优先，成功响应按路由缓存；离线回退「该路由缓存 → 首页缓存 → 内置离线页」。
   - /_next/static/（内容哈希、不可变）：缓存优先，不回源校验；新部署靠新哈希 + 版本清理。
   - 其余同源静态（图标/manifest 等）：stale-while-revalidate。
   - 跨域（Supabase / R2 照片 / 旧站图）与非 GET 一律直连，绝不缓存私人数据。
   更新：新 SW 装好后不自动接管，等页面横幅点「刷新」发 SKIP_WAITING（见 layout.tsx 内联脚本），
   避免正在填表单时被强刷。每次部署请 bump VERSION，旧缓存会在 activate 时清掉。 */
const VERSION = "v3-20261212-gh";
/* 子路径部署（GitHub Pages /mozi/）与根路径（CF 预览）共用：BASE 由 SW scope 推导 */
const BASE = new URL(self.registration.scope).pathname.replace(/\/$/, "");
const B = (u) => BASE + u;
const SHELL_CACHE = `muzi-shell-${VERSION}`;
const PAGE_CACHE = `muzi-pages-${VERSION}`;
const STATIC_CACHE = `muzi-static-${VERSION}`;
const KEEP = [SHELL_CACHE, PAGE_CACHE, STATIC_CACHE];

/* 预缓存：主要路由壳（trailingSlash 静态导出）+ PWA 必需文件。
   逐个 allSettled，单个 404 不拖垮整批安装。HTML 只是静态壳，不含私人数据。 */
const PRECACHE = [
  "/", "/health/", "/body/", "/us/", "/garden/", "/calendar/", "/more/",
  "/goals/", "/time/", "/family/", "/files/", "/ai/", "/settings/", "/tools/", "/finance/",
  "/manifest.webmanifest", "/icon.svg", "/icon-192.png", "/icon-512.png",
  "/icon-180.png",
];

const OFFLINE_HTML = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="theme-color" content="#08382b"><title>木子时光 · 离线</title>
<style>body{margin:0;min-height:100dvh;display:grid;place-items:center;background:#08382b;color:#fff8ec;
font-family:system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;text-align:center;padding:24px}
h1{font-size:22px;margin:0 0 10px}p{opacity:.85;line-height:1.7;margin:0 0 22px;font-size:15px}
button,a{display:inline-block;margin:0 6px;padding:12px 22px;border-radius:999px;border:0;font-size:15px;
background:#c2185b;color:#fff;text-decoration:none;cursor:pointer}a{background:rgba(255,248,236,.16)}</style></head>
<body><main><h1>现在没有网络 ♡</h1>
<p>这一页还没缓存过，所以离线打不开。<br>已打开过的页面可以离线看壳，健康/日记等数据要等联网后同步。</p>
<button onclick="location.reload()">重新连接</button><a href="./">回首页</a></main></body></html>`;

self.addEventListener("install", (e) => {
  e.waitUntil((async () => {
    const shell = await caches.open(SHELL_CACHE);
    await Promise.allSettled(PRECACHE.map((u) => shell.add(B(u))));
    /* 只缓存 HTML 壳不够：离线打开时引用的 JS chunk 也得在。
       解析首页 HTML 里的 /_next/static/ 资源（共享大 chunk + CSS）一并预缓存；
       各路由专属小 chunk 首次访问该页时由 fetch 处理器存入。 */
    try {
      const html = await (await fetch(B("/"), { cache: "no-cache" })).text();
      const assets = [...new Set(html.match(/\/_next\/static\/[^"'\s\\]+\.(?:js|css)/g) || [])];
      const statik = await caches.open(STATIC_CACHE);
      await Promise.allSettled(assets.map((u) => statik.add(u)));
    } catch { /* 解析失败不拖垮安装，运行时缓存兜底 */ }
    // 不 skipWaiting：等用户点更新横幅（首次安装无旧 SW 时浏览器会自动激活）
  })());
});

self.addEventListener("message", (e) => {
  if (e.data && e.data.type === "SKIP_WAITING") self.skipWaiting();
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((k) => k.startsWith("muzi-") && !KEEP.includes(k)).map((k) => caches.delete(k)),
      ))
      .then(() => trimCache(STATIC_CACHE, 160))
      .then(() => self.clients.claim()),
  );
});

/* 静态缓存上限：哈希资源只增不减，超限删最旧（Cache.keys 按插入序） */
async function trimCache(name, max) {
  const c = await caches.open(name);
  const keys = await c.keys();
  await Promise.all(keys.slice(0, Math.max(0, keys.length - max)).map((k) => c.delete(k)));
}

function cacheable(res) {
  return res && res.ok && res.type === "basic";
}

self.addEventListener("fetch", (e) => {
  const { request } = e;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return; // Supabase/R2/外站图：直连不缓存
  if (url.pathname === B("/sw.js")) return; // SW 本身永不缓存，保证更新能被发现
  if (request.headers.has("range")) return;

  if (request.mode === "navigate") {
    e.respondWith((async () => {
      try {
        const res = await fetch(request);
        if (cacheable(res)) {
          const copy = res.clone();
          caches.open(PAGE_CACHE).then((c) => c.put(request, copy)).catch(() => {});
        }
        return res;
      } catch {
        // 离线：先找这一页自己的缓存（带/不带尾斜杠都试），再首页，最后友好离线页
        const page = await caches.open(PAGE_CACHE);
        const shell = await caches.open(SHELL_CACHE);
        const alt = url.pathname.endsWith("/") ? url.pathname.slice(0, -1) : url.pathname + "/";
        const own = (await page.match(request, { ignoreSearch: true }))
          || (await shell.match(url.pathname))
          || (await shell.match(alt));
        if (own) return own;
        // 已知路由但预缓存失败时退首页壳；未知路径给友好离线页（拿首页 HTML 顶替会让路由对不上）
        const rel = url.pathname.slice(BASE.length) || "/"; const relAlt = alt.slice(BASE.length) || "/";
        if (PRECACHE.includes(rel) || PRECACHE.includes(relAlt)) {
          const home = (await page.match(B("/"), { ignoreSearch: true })) || (await shell.match(B("/")));
          if (home) return home;
        }
        return new Response(OFFLINE_HTML, { headers: { "Content-Type": "text/html; charset=utf-8" } });
      }
    })());
    return;
  }

  if (url.pathname.startsWith(B("/_next/static/"))) {
    // 内容哈希不可变：缓存优先，miss 才回源并存
    e.respondWith((async () => {
      const c = await caches.open(STATIC_CACHE);
      const hit = await c.match(request);
      if (hit) return hit;
      const res = await fetch(request);
      if (cacheable(res)) c.put(request, res.clone()).catch(() => {});
      return res;
    })());
    return;
  }

  // 其余同源静态：stale-while-revalidate（先给缓存，后台悄悄更新）
  e.respondWith((async () => {
    const c = await caches.open(SHELL_CACHE);
    const hit = await c.match(request, { ignoreSearch: true });
    const net = fetch(request).then((res) => {
      if (cacheable(res)) c.put(request, res.clone()).catch(() => {});
      return res;
    }).catch(() => hit);
    return hit || net;
  })());
});

self.addEventListener("push", (e) => {
  let title = "木子时光";
  let body = "有新的提醒，点开看看 ♡";
  let url = "/";
  try {
    const d = e.data ? e.data.json() : {};
    title = d.title || title;
    body = d.body || d.text || body;
    url = d.url || url;
  } catch {
    if (e.data) body = e.data.text() || body;
  }
  e.waitUntil(
    self.registration.showNotification(title, {
      body,
      icon: B("/icon-192.png"),
      badge: B("/icon-192.png"),
      lang: "zh-CN",
      data: { url },
    }),
  );
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || "/";
  e.waitUntil(
    clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
      for (const c of list) {
        if ("focus" in c) { c.navigate(url); return c.focus(); }
      }
      return clients.openWindow(url);
    }),
  );
});
