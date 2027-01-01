// /daily/write 専用。HTML とその初期描画用のハッシュ付き JS/CSS のみを同じ版で保持する。
const page = "/daily/write";
const prefix = "kensan-write-";
const cacheName = prefix + "v1";

function assets(html) {
  return Array.from(html.matchAll(/(?:src|href)="(\/assets\/[^"]+\.(?:js|css))"/g), match => match[1]);
}

async function prepare() {
  const cache = await caches.open(cacheName);
  const response = await fetch(page, {redirect:"error", cache:"no-store"});
  const html = await response.clone().text();
  if (!response.ok || !html.includes("/daily/manifest.webmanifest")) throw new Error("Missing shell");
  const files = assets(html);
  if (!files.length) throw new Error("Missing assets");
  await Promise.all(files.map(async url => {
    if (!await cache.match(url)) await cache.add(new Request(url, {redirect:"error"}));
  }));
  // 起動中のページが参照する直前の版も残し、古いハッシュの蓄積を防ぐ。
  const previous = await cache.match(page);
  const keep = new Set([page, ...files, ...assets(previous ? await previous.text() : "")]);
  await cache.put(page, response);
  for (const request of await cache.keys()) {
    if (!keep.has(new URL(request.url).pathname)) await cache.delete(request);
  }
}

self.addEventListener("install", event => event.waitUntil(prepare()));
self.addEventListener("activate", event => event.waitUntil(
  caches.keys().then(keys => Promise.all(keys
    .filter(key => key.startsWith(prefix) && key !== cacheName)
    .map(key => caches.delete(key))))
));
self.addEventListener("fetch", event => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin || event.request.method !== "GET") return;
  if (url.pathname !== page && !url.pathname.startsWith("/assets/")) return;
  if (url.pathname === page) event.waitUntil(prepare().catch(() => {}));
  const key = url.pathname === page ? page : event.request;
  event.respondWith(caches.match(key, {cacheName}).then(hit => hit || fetch(event.request)));
});
