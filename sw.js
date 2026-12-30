/* 木子时光 Service Worker（单文件版）：Web Push 通知 + 页面本地缓存优先。
   省流量（Kenny 2026-12-26）：打开只读手机/电脑本地缓存，零下载整包；
   页面内只查 sw.js 小文件（约5KB）探新版，有新版才下载一次新包并提示更新。 */
const CACHE = "muzi-11.50";
const VER = "11.50";
/* 拉新版 index：强制绕 HTTP 缓存（GitHub Pages max-age=600，普通 addAll 会把
   旧包存进新缓存，之后缓存优先永远旧版、点更新没效果——Kenny 2026-12-26）。
   校验包内版本号对上才入缓存；CDN 还没跟上就重试，实在不对宁可不缓存
   （打开时走网络），绝不把旧包毒进新缓存。 */
async function fetchFreshIndex() {
  for (let i = 0; i < 3; i++) {
    try {
      const res = await fetch(new Request("index.html?muzi_v=" + VER + "&ts=" + Date.now(), { cache: "no-store" }));
      if (res && res.ok) {
        const text = await res.clone().text();
        if (text.includes("v" + VER)) return res;
      }
    } catch (err) { /* 网络抖动重试 */ }
    if (i < 2) await new Promise((r) => setTimeout(r, 2000));
  }
  return null;
}
self.addEventListener("install", (e) => {
  e.waitUntil((async () => {
    try {
      const c = await caches.open(CACHE);
      const fresh = await fetchFreshIndex();
      if (fresh) await c.put("index.html", fresh);
      const mf = await fetch(new Request("manifest.webmanifest", { cache: "no-store" })).catch(() => null);
      if (mf && mf.ok) await c.put("manifest.webmanifest", mf);
    } catch (err) { /* 预缓存失败不挡激活，打开时走网络 */ }
    await self.skipWaiting();
  })());
});
self.addEventListener("activate", (e) => e.waitUntil(
  caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith("muzi-") && k !== CACHE && !k.startsWith("muzi-media-v1") && k !== "muzi-media-meta" && k !== "muzi-data-v1").map((k) => caches.delete(k))))
    .then(() => self.clients.claim())));
self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET") return;
  const mediaInfo = mediaStableKey(e.request.url);
  if (mediaInfo) { e.respondWith(handleMediaFetch(e, mediaInfo)); return; }
  try {
    const du = new URL(e.request.url);
    if (du.hostname.endsWith(".supabase.co") && du.pathname.startsWith("/rest/v1/")) {
      e.respondWith(handleDataFetch(e)); return;
    }
  } catch (err) { /* ignore */ }
  const url = new URL(e.request.url);
  if (url.origin !== self.location.origin) return;
  const isPage = e.request.mode === "navigate" || /\/(index\.html)?$/.test(url.pathname);
  const isStatic = /\/(manifest\.webmanifest|icon-\d+\.png)$/.test(url.pathname);
  if (!isPage && !isStatic) return;
  // 本地缓存优先：命中零流量秒开（离线也能开）；未命中才下载并存本地。
  // 新版探测走页面内 sw.js 小文件检查，不再每次打开后台重下整包。
  // 例外（点更新没效果修复）：带 muzi_update 参数或浏览器强制刷新(reload/no-cache)
  // 一律走网络拉新并回写缓存，点一次更新必到新版，不被旧缓存挡回。
  const forceFresh = isPage && (url.searchParams.has("muzi_update") || e.request.cache === "reload" || e.request.cache === "no-cache" || e.request.cache === "no-store");
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const key = isPage ? "index.html" : e.request;
    if (!forceFresh) {
      const hit = await cache.match(key, { ignoreSearch: true });
      if (hit) return hit;
    }
    try {
      const res = isPage
        ? await fetch(new Request(url.pathname + "?muzi_v=" + VER + "&ts=" + Date.now(), { cache: "no-store" }))
        : await fetch(e.request);
      if (res && res.ok) {
        if (isPage) {
          const text = await res.clone().text().catch(() => "");
          if (text.includes("v" + VER)) cache.put(key, res.clone()).catch(() => {});
          else if (forceFresh) return res; // CDN 未跟上：先给网络版，不毒缓存，下次再拉
        } else cache.put(key, res.clone()).catch(() => {});
      }
      return res;
    } catch (err) {
      const hit = await cache.match(key, { ignoreSearch: true });
      if (hit) return hit;
      throw err;
    }
  })());
});

self.addEventListener("push", (e) => {
  let title = "有新提醒";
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

/* ---------- 媒体本地缓存（Kenny 2026-12-23：打开一次后缓存到手机，以后不走流量）----------
   照片/缩略图/封面 cache-first；缓存键用稳定文件 key（剥离签名参数），
   R2/七牛/Supabase 任一来源取到的同一 key 进同一缓存。
   只管媒体请求，绝不缓存页面/JS/CSS（页面仍走上面的网络优先，防旧版）。
   上限 400MB，LRU 清理（索引存媒体缓存内 __media_index__）。
   视频：整文件已缓存时支持 Range 分段回放（206 切片）；未缓存时 Range 请求
   直通网络不缓存分段（iOS Safari 对 SW 媒体流支持有限，封面保证缓存，
   视频整文件在完整下载后经 cache-media 消息入缓存，再播走本地）。 */
/* 按账号隔离（Kenny 2026-12-24）：cache 名 muzi-media-v1-<账号哈希>，
   退出登录不清媒体、只清数据缓存；换账号只读自己那份。
   当前账号指针存 meta 缓存，SW 重启后仍知道是谁；退出时清指针。 */
const MEDIA_META = "muzi-media-meta";
let mediaAccount = null; // null=未读 meta，""=未登录
const mediaCacheName = (acct) => (acct ? "muzi-media-v1-" + acct : null);
async function currentMediaAccount() {
  if (mediaAccount !== null) return mediaAccount;
  try {
    const meta = await caches.open(MEDIA_META);
    const hit = await meta.match(new Request(self.registration.scope + "__media_account__"));
    mediaAccount = hit ? (await hit.text()).trim() : "";
  } catch (err) { mediaAccount = ""; }
  return mediaAccount;
}
async function setMediaAccount(acct) {
  mediaAccount = acct || "";
  try {
    const meta = await caches.open(MEDIA_META);
    const req = new Request(self.registration.scope + "__media_account__");
    if (mediaAccount) await meta.put(req, new Response(mediaAccount));
    else await meta.delete(req);
  } catch (err) { /* ignore */ }
}
const MEDIA_CAP = 400 * 1024 * 1024;
const MEDIA_MAX_FILE = 60 * 1024 * 1024;
const mediaIsVideo = (k) => /\.(mp4|webm|mov|m4v)$/i.test(k);
function mediaStableKey(rawUrl) {
  try {
    const u = new URL(rawUrl);
    if (u.hostname === "photo-r2-gateway.kunyao-hu.workers.dev" && u.pathname === "/get") {
      const k = u.searchParams.get("key");
      return k ? { key: k, video: mediaIsVideo(k) } : null;
    }
    const m = u.pathname.match(/\/storage\/v1\/(?:object|render\/image)\/sign\/mozi-photos\/(.+)$/);
    if (m) {
      const k = decodeURIComponent(m[1]);
      const variant = u.pathname.includes("/render/") ? "?w=" + (u.searchParams.get("width") || "480") : "";
      return { key: k + variant, video: mediaIsVideo(k) };
    }
    // 七牛私有签名：/<key>?e=<exp>&token=<ak:sign>。省流量（v11.49）：
    // 认域名（新加坡 img.mozitime.dynv6.net / 华南 clouddn.com）+ 媒体扩展名，
    // 不再限定文件夹白名单——chat/diary 等旧前缀的图此前进不了本地缓存，
    // 每次打开都重新下载。
    if (u.searchParams.has("e") && u.searchParams.has("token") &&
        (u.hostname === "img.mozitime.dynv6.net" || u.hostname.endsWith(".clouddn.com"))) {
      const k = decodeURIComponent(u.pathname.replace(/^\//, ""));
      if (/^[\w-]+\/[\w.\/-]+\.(jpg|jpeg|png|webp|gif|mp4|webm|mov|m4v|pdf)$/i.test(k))
        return { key: k, video: mediaIsVideo(k) };
    }
  } catch (err) { /* 非媒体 URL */ }
  return null;
}
const mediaCacheReq = (key) => new Request(self.registration.scope + "__media__/" + encodeURIComponent(key));
const mediaIndexReq = () => new Request(self.registration.scope + "__media_index__");
async function mediaReadIndex(cache) {
  try {
    const hit = await cache.match(mediaIndexReq());
    if (!hit) return {};
    const j = await hit.json();
    return j && typeof j === "object" ? j : {};
  } catch (err) { return {}; }
}
async function mediaWriteIndex(cache, idx) {
  try {
    await cache.put(mediaIndexReq(), new Response(JSON.stringify(idx), { headers: { "Content-Type": "application/json" } }));
  } catch (err) { /* 索引写失败不挡看图 */ }
}
let mediaPutChain = Promise.resolve();
function mediaPut(cache, key, response) {
  // 串行写索引，防多图并发入缓存时索引互相覆盖丢条目
  mediaPutChain = mediaPutChain.then(() => mediaPutInner(cache, key, response)).catch(() => {});
  return mediaPutChain;
}
async function mediaPutInner(cache, key, response) {
  try {
    const blob = await response.blob();
    if (!blob.size || blob.size > MEDIA_MAX_FILE) return;
    const type = response.headers.get("Content-Type") || blob.type || "application/octet-stream";
    await cache.put(mediaCacheReq(key), new Response(blob, { headers: { "Content-Type": type, "Content-Length": String(blob.size) } }));
    const idx = await mediaReadIndex(cache);
    idx[key] = { size: blob.size, ts: Date.now() };
    let total = Object.values(idx).reduce((a, x) => a + (x.size || 0), 0);
    if (total > MEDIA_CAP) {
      const oldest = Object.entries(idx).sort((a, b) => (a[1].ts || 0) - (b[1].ts || 0));
      for (const [k, v] of oldest) {
        if (total <= MEDIA_CAP || k === key) continue;
        await cache.delete(mediaCacheReq(k));
        total -= v.size || 0;
        delete idx[k];
      }
    }
    await mediaWriteIndex(cache, idx);
  } catch (err) { /* 缓存失败不挡看图 */ }
}
async function mediaTouch(cache, key) {
  try {
    const idx = await mediaReadIndex(cache);
    if (idx[key] && Date.now() - (idx[key].ts || 0) > 3600000) {
      idx[key].ts = Date.now();
      await mediaWriteIndex(cache, idx);
    }
  } catch (err) { /* ignore */ }
}
async function mediaRangeResponse(hit, range) {
  const blob = await hit.blob();
  const m = /bytes=(\d*)-(\d*)/.exec(range || "");
  if (!m) return new Response(blob, { headers: { "Content-Type": hit.headers.get("Content-Type") || "video/mp4", "Accept-Ranges": "bytes" } });
  let start = m[1] ? Number(m[1]) : 0;
  let end = m[2] ? Number(m[2]) : blob.size - 1;
  if (Number.isNaN(start) || start < 0) start = 0;
  if (Number.isNaN(end) || end >= blob.size) end = blob.size - 1;
  if (start > end) return new Response(null, { status: 416, headers: { "Content-Range": "bytes */" + blob.size } });
  return new Response(blob.slice(start, end + 1), {
    status: 206,
    headers: {
      "Content-Type": hit.headers.get("Content-Type") || "video/mp4",
      "Content-Range": "bytes " + start + "-" + end + "/" + blob.size,
      "Content-Length": String(end - start + 1),
      "Accept-Ranges": "bytes",
    },
  });
}
/* 只留当天（Kenny 2026-12-24）：按写入日期，跨天自动清旧条目。
   登录定账号时清一次，当天首次媒体请求再兜底清一次。 */
let lastPruneDay = "";
const dayOf = (ts) => { const d = new Date(ts); return d.getFullYear() + "-" + (d.getMonth() + 1) + "-" + d.getDate(); };
async function pruneStaleMedia(acct) {
  if (!acct) return;
  const today = dayOf(Date.now());
  if (lastPruneDay === acct + "@" + today) return;
  lastPruneDay = acct + "@" + today;
  try {
    const cache = await caches.open(mediaCacheName(acct));
    const idx = await mediaReadIndex(cache);
    let changed = false;
    for (const [k, v] of Object.entries(idx)) {
      if (dayOf(v.ts || 0) !== today) { await cache.delete(mediaCacheReq(k)); delete idx[k]; changed = true; }
    }
    if (changed) await mediaWriteIndex(cache, idx);
  } catch (err) { /* 清理失败不挡看图 */ }
}
async function handleMediaFetch(e, info) {
  const acct = await currentMediaAccount();
  if (!acct) return fetch(e.request); // 未登录不读不写媒体缓存
  await pruneStaleMedia(acct);
  const cache = await caches.open(mediaCacheName(acct));
  let hit = await cache.match(mediaCacheReq(info.key));
  if (hit) {
    const idx = await mediaReadIndex(cache);
    if (dayOf(idx[info.key]?.ts || 0) !== dayOf(Date.now())) {
      await cache.delete(mediaCacheReq(info.key)); // 跨天旧条目不 serve，重新下载
      hit = null;
    }
  }
  const range = e.request.headers.get("range");
  if (hit) {
    e.waitUntil(mediaTouch(cache, info.key));
    if (range) return mediaRangeResponse(hit, range);
    return hit;
  }
  if (info.video && range) return fetch(e.request); // 未缓存视频分段直通，不缓存 206
  let res;
  try {
    res = await fetch(e.request.url, { mode: "cors", credentials: "omit" });
  } catch (err) {
    return fetch(e.request); // 无 CORS 的来源（如七牛域名未配 CORS）直通不缓存
  }
  if (res.ok) e.waitUntil(mediaPut(cache, info.key, res.clone()));
  return res;
}
self.addEventListener("message", (e) => {
  const d = e.data || {};
  if (d.type === "SKIP_WAITING") { self.skipWaiting(); return; }
  if (d.type === "set-media-account") {
    e.waitUntil((async () => { await setMediaAccount(d.account || ""); await pruneStaleMedia(d.account || ""); })());
    return;
  }
  if (d.type === "clear-data-cache") {
    // 退出登录：只清数据缓存 + 账号指针，媒体缓存保留
    e.waitUntil(Promise.all([caches.delete(DATA_CACHE), setMediaAccount("")]));
    return;
  }
  if (d.type === "clear-media-cache") {
    // 设置里手动清：只清当前账号媒体 + 数据
    e.waitUntil((async () => {
      const acct = d.account || (await currentMediaAccount());
      if (acct) await caches.delete(mediaCacheName(acct));
      await caches.delete(DATA_CACHE);
    })());
    return;
  }
  if (d.type === "delete-media" && Array.isArray(d.keys)) {
    e.waitUntil((async () => {
      const acct = d.account || (await currentMediaAccount());
      if (!acct) return;
      const cache = await caches.open(mediaCacheName(acct));
      const idx = await mediaReadIndex(cache);
      for (const ref of d.keys) {
        const key = String(ref).replace(/^r2:/, "");
        for (const k of [key, "thumb/" + key, key.replace(/\.(mp4|webm|mov|m4v)$/i, ".poster.jpg")]) {
          await cache.delete(mediaCacheReq(k));
          delete idx[k];
        }
      }
      await mediaWriteIndex(cache, idx);
    })());
    return;
  }
  if (d.type === "cache-media" && d.url) {
    const info = mediaStableKey(d.url);
    if (!info) return;
    e.waitUntil((async () => {
      const acct = d.account || (await currentMediaAccount());
      if (!acct) return;
      const cache = await caches.open(mediaCacheName(acct));
      if (await cache.match(mediaCacheReq(info.key))) return;
      try {
        const res = await fetch(d.url, { mode: "cors", credentials: "omit" });
        if (res.ok) await mediaPut(cache, info.key, res);
      } catch (err) { /* 缓存失败下次再说 */ }
    })());
  }
});

/* ---------- 离线数据缓存：Supabase REST GET 最近响应 network-first ----------
   在线拿新数据并存一份，离线回退最近一份不白屏。只缓存 GET 数据接口，
   不缓存页面/JS/CSS。按账号隔离（Authorization 哈希进键），退出登录全清（媒体缓存按账号保留不清）。 */
const DATA_CACHE = "muzi-data-v1";
function dataCacheKey(req) {
  const auth = req.headers.get("Authorization") || "";
  let h = 0;
  const s = auth + "|" + req.url;
  for (let i = 0; i < s.length; i++) h = ((h << 5) - h + s.charCodeAt(i)) | 0;
  return new Request(self.registration.scope + "__data__/" + (h >>> 0).toString(36) + "/" + encodeURIComponent(req.url));
}
async function handleDataFetch(e) {
  const cache = await caches.open(DATA_CACHE);
  const key = dataCacheKey(e.request);
  try {
    const res = await fetch(e.request);
    if (res.ok) {
      const copy = res.clone();
      e.waitUntil((async () => {
        await cache.delete(key);
        await cache.put(key, copy);
        const keys = await cache.keys();
        for (let i = 0; i < keys.length - 120; i++) await cache.delete(keys[i]);
      })());
    }
    return res;
  } catch (err) {
    const hit = await cache.match(key);
    if (hit) return hit;
    throw err;
  }
}
