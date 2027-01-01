// 入力画面だけを保存する。認証画面や API の応答、日記本文は対象外。
const shell = new URL("write.html", self.location.href).href;
const cacheName = "kensan-diary-shell-v3";

async function loadShell() {
  const response = await fetch(shell, { redirect: "error", cache: "no-cache" });
  if (!response.ok || !(await response.clone().text()).includes('id="diary-composer"')) {
    throw new Error("Diary shell unavailable");
  }
  const cache = await caches.open(cacheName);
  await cache.put(shell, response.clone());
  return response;
}

self.addEventListener("install", event => event.waitUntil(loadShell()));
self.addEventListener("fetch", event => {
  if (event.request.method !== "GET" || event.request.url !== shell) return;
  // 宅外で接続がタイムアウトする間も、前回取得した画面で書き始められる。
  const refresh = loadShell().catch(() => Response.error());
  event.waitUntil(refresh);
  event.respondWith(caches.match(shell, {cacheName}).then(cached => cached || refresh));
});
