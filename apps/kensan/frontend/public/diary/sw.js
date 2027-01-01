importScripts("queue.js");

const shell = new URL("write.html", self.location.href).href;
const script = new URL("queue.js", self.location.href).href;
const cacheName = "kensan-diary-shell-v2";

// 認証画面や API の応答はキャッシュしない。
async function refresh(url) {
  const response = await fetch(url, { redirect:"error", cache:"no-cache" });
  const marker = url === shell ? 'id="diary-composer"' : "const diaryQueue";
  if (!response.ok || !(await response.clone().text()).includes(marker)) {
    throw new Error("Diary shell unavailable");
  }
  const cache = await caches.open(cacheName);
  await cache.put(url, response.clone());
  return response;
}

self.addEventListener("install", event => event.waitUntil(Promise.all([refresh(shell), refresh(script)])));
self.addEventListener("fetch", event => {
  const url = event.request.url;
  if (event.request.method !== "GET" || (url !== shell && url !== script)) return;
  const update = refresh(url).catch(() => Response.error());
  event.waitUntil(update);
  event.respondWith(caches.match(url, {cacheName}).then(cached => cached || update));
});

self.addEventListener("sync", event => {
  if (event.tag !== "diary") return;
  event.waitUntil(diaryQueue.flush().finally(async () => {
    for (const client of await self.clients.matchAll()) client.postMessage("diary-sync");
  }));
});
