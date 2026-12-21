/* TT-BikeFit 在线版（GitHub Pages）本地存储层
 *
 * 本地 server.ts 模式（127.0.0.1 / localhost）：这个文件什么都不做。
 * 在线版（github.io 等）：拦截 /api/records* 请求，改用浏览器里的 IndexedDB 存
 *   视频 / 记录 / 关键点，接口形状和 server.ts 保持一致，前端业务代码不用管存哪。
 */
(function () {
  const host = location.hostname;
  const isLocalServer =
    !/^https?:$/.test(location.protocol) ||
    host === "127.0.0.1" ||
    host === "localhost" ||
    host === "[::1]" ||
    host === "::1";
  if (isLocalServer) return;

  const DB_NAME = "ttbikefit-web";
  const STORE = "records";
  const DB_VERSION = 1;

  let dbPromise = null;
  function openDB() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      let req;
      try {
        req = indexedDB.open(DB_NAME, DB_VERSION);
      } catch (e) {
        reject(new Error("浏览器本地存储不可用（请关闭无痕/隐私模式后重试）"));
        return;
      }
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: "id" });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error("无法打开浏览器本地存储"));
    });
    return dbPromise;
  }

  const reqP = (r) =>
    new Promise((resolve, reject) => {
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error || new Error("本地存储请求失败"));
    });

  // 在一个事务里做事：fn(store, done) 完成后事务提交，resolve 传给 done 的值
  async function withStore(mode, fn) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      let tx;
      try {
        tx = db.transaction(STORE, mode);
      } catch (e) {
        reject(e);
        return;
      }
      const store = tx.objectStore(STORE);
      let out;
      tx.oncomplete = () => resolve(out);
      tx.onerror = () => reject(tx.error || new Error("本地存储写入失败"));
      tx.onabort = () => reject(tx.error || new Error("本地存储中断"));
      Promise.resolve()
        .then(() => fn(store, (v) => (out = v)))
        .catch((e) => {
          try { tx.abort(); } catch {}
          reject(e);
        });
    });
  }

  const getRec = (id) => withStore("readonly", async (store, done) => done(await reqP(store.get(id))));
  const putRec = (rec) => withStore("readwrite", (store) => store.put(rec));
  const delRec = (id) => withStore("readwrite", (store) => store.delete(id));
  const listAll = () => withStore("readonly", async (store, done) => done(await reqP(store.getAll())));

  function summarize(rec) {
    const meta = rec.meta || {};
    return {
      id: rec.id,
      name: meta.name ?? rec.id,
      createdAt: meta.createdAt ?? 0,
      updatedAt: meta.updatedAt ?? meta.createdAt ?? 0,
      hasVideo: !!rec.video,
      hasLandmarks: rec.landmarks != null,
      hasBB: !!meta.bb,
      discipline: meta.discipline ?? null,
      style: meta.style ?? null,
      duration: meta.video?.duration ?? 0,
      power: meta.setup?.power ?? "",
      cadence: meta.setup?.cadence ?? "",
      setupName: meta.setup?.bikeConfig ?? "",
      bike: meta.frameGeo
        ? `${meta.frameGeo.modelName ?? ""}${meta.frameGeo.size != null ? " " + meta.frameGeo.size : ""}`.trim()
        : "",
    };
  }

  // ---------- 视频 blob URL 缓存 ----------
  const blobUrls = new Map();
  async function videoURL(id) {
    if (blobUrls.has(id)) return blobUrls.get(id);
    const rec = await getRec(id);
    if (!rec || !rec.video) throw new Error("该记录缺少视频文件");
    const u = URL.createObjectURL(rec.video);
    blobUrls.set(id, u);
    return u;
  }
  function forgetVideoURL(id) {
    const u = blobUrls.get(id);
    if (u) {
      blobUrls.delete(id);
      try { URL.revokeObjectURL(u); } catch {}
    }
  }

  // ---------- 假接口 /api/records* ----------
  const jsonResponse = (data, status = 200) =>
    new Response(JSON.stringify(data), {
      status,
      headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
    });

  function parseJsonBody(init) {
    try {
      if (init && typeof init.body === "string") return JSON.parse(init.body || "{}");
    } catch {}
    return {};
  }

  async function handleApi(url, init) {
    const method = String((init && init.method) || "GET").toUpperCase();
    const parts = url.pathname.split("/").filter(Boolean); // ["api","records", id, ...]
    if (parts[1] !== "records") return jsonResponse({ error: "not found" }, 404);

    // /api/records
    if (parts.length === 2) {
      if (method === "GET") {
        const all = await listAll();
        return jsonResponse(all.map(summarize).sort((a, b) => b.createdAt - a.createdAt));
      }
      if (method === "POST") {
        const body = parseJsonBody(init);
        const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
        const now = Date.now();
        const meta = {
          id,
          name: body.name || "未命名记录",
          createdAt: now,
          updatedAt: now,
          videoFile: null,
          setup: body.setup ?? {},
        };
        await putRec({ id, meta, landmarks: null, video: null });
        return jsonResponse(meta);
      }
    }

    const id = parts[2] || "";
    if (!/^[a-z0-9_-]+$/i.test(id)) return jsonResponse({ error: "bad id" }, 400);
    const rec = await getRec(id);
    if (!rec) return jsonResponse({ error: "not found" }, 404);

    // /api/records/:id
    if (parts.length === 3) {
      if (method === "GET") {
        return jsonResponse({ meta: rec.meta || {}, landmarks: rec.landmarks ?? null });
      }
      if (method === "DELETE") {
        forgetVideoURL(id);
        await delRec(id);
        return jsonResponse({ ok: true });
      }
    }

    // /api/records/:id/meta
    if (parts[3] === "meta" && method === "PUT") {
      const body = parseJsonBody(init);
      rec.meta = { ...(rec.meta || {}), ...body, id, updatedAt: Date.now() };
      await putRec(rec);
      return jsonResponse(rec.meta);
    }

    // /api/records/:id/landmarks
    if (parts[3] === "landmarks") {
      if (method === "PUT") {
        rec.landmarks = parseJsonBody(init);
        await putRec(rec);
        return jsonResponse({ ok: true });
      }
      if (method === "GET") return jsonResponse(rec.landmarks ?? null);
    }

    // /api/records/:id/video
    if (parts[3] === "video") {
      if (method === "POST") {
        const ext = (url.searchParams.get("ext") || "mp4").toLowerCase().replace(/[^a-z0-9]/g, "") || "mp4";
        const blob = init && init.body;
        if (!blob || typeof blob.size !== "number") return jsonResponse({ error: "no video body" }, 400);
        forgetVideoURL(id);
        rec.video = blob;
        rec.meta = { ...(rec.meta || {}), id, videoFile: "video." + ext, updatedAt: Date.now() };
        await putRec(rec);
        return jsonResponse({ ok: true, videoFile: rec.meta.videoFile, size: rec.video.size });
      }
      if (method === "GET") {
        if (!rec.video) return jsonResponse({ error: "no video" }, 404);
        return new Response(rec.video, {
          headers: { "Content-Type": rec.video.type || "video/mp4", "Cache-Control": "no-store" },
        });
      }
    }

    return jsonResponse({ error: "not found" }, 404);
  }

  const realFetch = window.fetch.bind(window);
  window.fetch = async function (input, init) {
    let url = null;
    try {
      const raw = typeof input === "string" ? input : input && input.url ? input.url : String(input);
      url = new URL(raw, location.href);
    } catch {}
    if (url && url.pathname.startsWith("/api/")) {
      try {
        return await handleApi(url, init || {});
      } catch (e) {
        return jsonResponse({ error: String((e && e.message) || e) }, 500);
      }
    }
    return realFetch(input, init);
  };

  window.TT_LOCAL_STORE = { enabled: true, videoURL };

  // 页面上显示“数据只存本机浏览器”的提示条
  const notice = document.getElementById("onlineNotice");
  if (notice) notice.hidden = false;
})();
