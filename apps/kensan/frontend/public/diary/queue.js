// Window と Service Worker が同じ送信待ちデータを使う。
const diaryQueue = (() => {
  let database;
  function open() {
    database ??= new Promise((resolve, reject) => {
      const request = indexedDB.open("kensan-diary", 1);
      request.onupgradeneeded = () => request.result.createObjectStore("entries", {keyPath:"id"});
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    return database;
  }

  async function run(mode, operation) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("entries", mode);
      const request = operation(tx.objectStore("entries"));
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error);
    });
  }
  const add = entry => run("readwrite", store => store.add(entry));
  const pending = () => run("readonly", store => store.count());

  async function flush() {
    const entries = await run("readonly", store => store.getAll());
    entries.sort((a,b) => a.recordedAt.localeCompare(b.recordedAt));
    for (const entry of entries) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 15000);
      try {
        const res = await fetch("/api/v1/daily/capture", {
          method:"POST", headers:{"Content-Type":"application/json"}, redirect:"error",
          body:JSON.stringify(entry), signal:controller.signal
        });
        if (!res.ok || (await res.json()).id !== entry.id) throw new Error("No receipt");
        await run("readwrite", store => store.delete(entry.id));
      } finally {
        clearTimeout(timeout);
      }
    }
  }
  return {add, pending, flush};
})();
