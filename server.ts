// TT-BikeFit 本地服务：静态文件 + 记录存取（全部在本机，不联网）
import { join, extname, normalize } from "node:path";
import { mkdir, readdir, readFile, writeFile, rm } from "node:fs/promises";

const ROOT = import.meta.dir;
const PUBLIC = join(ROOT, "public");
const DATA = join(ROOT, "data", "records");
await mkdir(DATA, { recursive: true });

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".wasm": "application/wasm",
  ".task": "application/octet-stream",
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
  ".mkv": "video/x-matroska",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};

function safeJoin(base: string, rel: string): string | null {
  const p = normalize(rel).replace(/^([/\\])+/, "");
  if (p.includes("..")) return null;
  return join(base, p);
}

async function serveFile(fp: string, req: Request): Promise<Response> {
  const f = Bun.file(fp);
  if (!(await f.exists())) return new Response("Not found", { status: 404 });
  const size = f.size;
  const type = MIME[extname(fp).toLowerCase()] ?? "application/octet-stream";
  const range = req.headers.get("range");
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (m) {
      let start = m[1] ? parseInt(m[1]) : 0;
      let end = m[2] ? parseInt(m[2]) : size - 1;
      if (start >= size) {
        return new Response("Range Not Satisfiable", {
          status: 416,
          headers: { "Content-Range": `bytes */${size}` },
        });
      }
      if (end >= size) end = size - 1;
      const slice = f.slice(start, end + 1);
      return new Response(slice, {
        status: 206,
        headers: {
          "Content-Type": type,
          "Content-Length": String(end - start + 1),
          "Content-Range": `bytes ${start}-${end}/${size}`,
          "Accept-Ranges": "bytes",
          "Cache-Control": "no-store",
        },
      });
    }
  }
  return new Response(f, {
    headers: { "Content-Type": type, "Accept-Ranges": "bytes", "Cache-Control": "no-store" },
  });
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

function recDir(id: string): string | null {
  if (!/^[a-z0-9_-]+$/i.test(id)) return null;
  return join(DATA, id);
}

async function readJson<T>(fp: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await readFile(fp, "utf-8")) as T;
  } catch {
    return fallback;
  }
}

async function listRecords() {
  const out: any[] = [];
  for (const id of await readdir(DATA)) {
    const dir = join(DATA, id);
    const meta = await readJson<any>(join(dir, "meta.json"), null);
    if (!meta) continue;
    const lmFile = Bun.file(join(dir, "landmarks.json"));
    out.push({
      id,
      name: meta.name ?? id,
      createdAt: meta.createdAt ?? 0,
      updatedAt: meta.updatedAt ?? meta.createdAt ?? 0,
      hasVideo: !!meta.videoFile,
      hasLandmarks: await lmFile.exists(),
      hasBB: !!meta.bb,
      discipline: meta.discipline ?? null,
      style: meta.style ?? null,
      duration: meta.video?.duration ?? 0,
      power: meta.setup?.power ?? "",
      cadence: meta.setup?.cadence ?? "",
      setupName: meta.setup?.bikeConfig ?? "",
      bike: meta.frameGeo ? `${meta.frameGeo.modelName ?? ""}${meta.frameGeo.size != null ? " " + meta.frameGeo.size : ""}`.trim() : "",
    });
  }
  out.sort((a, b) => b.createdAt - a.createdAt);
  return out;
}

async function api(req: Request, url: URL): Promise<Response> {
  const parts = url.pathname.split("/").filter(Boolean); // ["api","records", id, ...]
  const method = req.method.toUpperCase();

  if (parts[1] !== "records") return json({ error: "not found" }, 404);

  // /api/records
  if (parts.length === 2) {
    if (method === "GET") return json(await listRecords());
    if (method === "POST") {
      const body = await req.json().catch(() => ({}));
      const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      const dir = join(DATA, id);
      await mkdir(dir, { recursive: true });
      const now = Date.now();
      const meta = {
        id,
        name: body.name || "未命名记录",
        createdAt: now,
        updatedAt: now,
        videoFile: null,
        setup: body.setup ?? {},
      };
      await writeFile(join(dir, "meta.json"), JSON.stringify(meta, null, 2));
      return json(meta);
    }
  }

  const id = parts[2];
  const dir = recDir(id ?? "");
  if (!dir) return json({ error: "bad id" }, 400);
  if (!(await Bun.file(join(dir, "meta.json")).exists())) return json({ error: "not found" }, 404);

  // /api/records/:id
  if (parts.length === 3) {
    if (method === "GET") {
      const meta = await readJson<any>(join(dir, "meta.json"), {});
      const landmarks = await readJson<any>(join(dir, "landmarks.json"), null);
      return json({ meta, landmarks });
    }
    if (method === "DELETE") {
      await rm(dir, { recursive: true, force: true });
      return json({ ok: true });
    }
  }

  // /api/records/:id/meta
  if (parts[3] === "meta") {
    if (method === "PUT") {
      const body = await req.json();
      const old = await readJson<any>(join(dir, "meta.json"), {});
      const meta = { ...old, ...body, id, updatedAt: Date.now() };
      await writeFile(join(dir, "meta.json"), JSON.stringify(meta, null, 2));
      return json(meta);
    }
  }

  // /api/records/:id/landmarks
  if (parts[3] === "landmarks") {
    if (method === "PUT") {
      const body = await req.json();
      await writeFile(join(dir, "landmarks.json"), JSON.stringify(body));
      return json({ ok: true });
    }
    if (method === "GET") {
      return json(await readJson<any>(join(dir, "landmarks.json"), null));
    }
  }

  // /api/records/:id/video  (POST 上传 / GET 播放)
  if (parts[3] === "video") {
    if (method === "POST") {
      const ext = (url.searchParams.get("ext") || "mp4").toLowerCase().replace(/[^a-z0-9]/g, "") || "mp4";
      const old = await readJson<any>(join(dir, "meta.json"), {});
      if (old.videoFile) await rm(join(dir, old.videoFile), { force: true });
      const fileName = "video." + ext;
      const target = join(dir, fileName);
      await Bun.write(target, req);
      const meta = { ...old, id, videoFile: fileName, updatedAt: Date.now() };
      await writeFile(join(dir, "meta.json"), JSON.stringify(meta, null, 2));
      return json({ ok: true, videoFile: fileName, size: Bun.file(target).size });
    }
    if (method === "GET") {
      const meta = await readJson<any>(join(dir, "meta.json"), {});
      if (!meta.videoFile) return json({ error: "no video" }, 404);
      return serveFile(join(dir, meta.videoFile), req);
    }
  }

  return json({ error: "not found" }, 404);
}

let port = 3210;
for (; port < 3240; port++) {
  try {
    const s = Bun.serve({
      port,
      hostname: "127.0.0.1",
      idleTimeout: 120,
      // 默认只有 128MB，大视频（手机拍的几分钟就 200MB+）会被直接断掉，这里放到 8GB
      maxRequestBodySize: 8 * 1024 * 1024 * 1024,
      async fetch(req) {
        const url = new URL(req.url);
        if (url.pathname.startsWith("/api/")) {
          try {
            return await api(req, url);
          } catch (e: any) {
            return json({ error: String(e?.message ?? e) }, 500);
          }
        }
        const rel = url.pathname === "/" ? "/index.html" : url.pathname;
        const fp = safeJoin(PUBLIC, decodeURIComponent(rel));
        if (!fp) return new Response("Bad path", { status: 400 });
        return serveFile(fp, req);
      },
    });
    console.log(`TT-BikeFit 已启动： http://127.0.0.1:${port}`);
    console.log("保持这个窗口开着；关掉窗口 = 关掉软件。");
    break;
  } catch (e) {
    if (port === 3239) throw e;
  }
}
