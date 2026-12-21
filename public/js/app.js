// TT·BIKEFIT Pro Lab 前端主程序：界面、视频、HiDPI HUD、放大镜、曲线、导出、相位对比
import {
  POINT_KEYS, POINT_LABELS, SIDE_MAP, METRICS, METRIC_KEYS,
  buildFrameData, findCycles, summarize, cleanClips, generateFindings,
  judgeValue, statusText, angleDeg, inclineDeg,
} from "./metrics.js";
import { DISCIPLINES, JUDGED, getRange, fitSettings, disciplineLabel, styleLabel } from "./ranges.js";
import { parseFrameGeo, frameGeoLines } from "./framegeo.js";
import { buildCSV, buildReportHTML } from "./report.js";
import { FilesetResolver, PoseLandmarker } from "../vendor/mediapipe/vision_bundle.mjs";

// 站点根地址：本地 server 是 http://127.0.0.1:3210/，GitHub Pages 是 https://xxx.github.io/TT-BikeFit/
const BASE = new URL("../", import.meta.url).href;

// 手机/平板（含 iPadOS 伪装成 Macintosh 的 UA）
const IS_MOBILE_DEVICE =
  /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || "") ||
  ((navigator.maxTouchPoints || 0) > 1 && /Macintosh/i.test(navigator.userAgent || ""));

// 在线版的模型和识别引擎优先走 jsDelivr（GitHub 仓库镜像，国内一般能直连，不用翻墙）
// 注意：heavy 模型 30MB 超过 jsDelivr 的 20MB 单文件限制，镜像上是拆成 .part1/.part2 两片，下完拼接
const ASSET_MIRRORS = window.TT_LOCAL_STORE
  ? [
      "https://cdn.jsdelivr.net/gh/zh3538925481-gif/TT-BikeFit@main/public/",
      "https://fastly.jsdelivr.net/gh/zh3538925481-gif/TT-BikeFit@main/public/",
      "https://gcore.jsdelivr.net/gh/zh3538925481-gif/TT-BikeFit@main/public/",
    ]
  : [];

let assetBasePromise = null;
// 探一下哪个镜像通（拿个小文件试），返回用哪个源当资源根；全不通就回本站
function getAssetBase() {
  if (!ASSET_MIRRORS.length) return Promise.resolve(BASE);
  if (!assetBasePromise) {
    assetBasePromise = (async () => {
      for (const b of ASSET_MIRRORS) {
        try {
          const ac = new AbortController();
          const tm = setTimeout(() => ac.abort(), 6000);
          const r = await fetch(b + "vendor/mediapipe/vision_bundle.mjs", { signal: ac.signal });
          clearTimeout(tm);
          try { r.body?.cancel?.(); } catch {}
          if (r.ok) return b;
        } catch {}
      }
      return BASE;
    })();
  }
  return assetBasePromise;
}

// 按顺序尝试多个地址，谁通用谁；返回完整 Uint8Array
// perTryMs 是“多久没新数据就换源”：只要数据在持续往下来（哪怕很慢）就不会被打断，真卡住才换下一个
async function fetchBytesWithFallback(urls, onProgress, perTryMs = 25000) {
  let lastErr = null;
  for (const url of urls) {
    const ac = new AbortController();
    let timer = null;
    const arm = (ms) => { clearTimeout(timer); timer = setTimeout(() => ac.abort(), ms); };
    arm(perTryMs);
    try {
      const r = await fetch(url, { signal: ac.signal });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      if (!(r.body && r.body.getReader)) {
        const buf = new Uint8Array(await r.arrayBuffer());
        clearTimeout(timer);
        if (onProgress) onProgress(buf.length, buf.length, url);
        return buf;
      }
      const total = Number(r.headers.get("content-length")) || 0;
      const reader = r.body.getReader();
      const chunks = [];
      let got = 0;
      for (;;) {
        arm(perTryMs);
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        got += value.length;
        if (onProgress) onProgress(got, total, url);
      }
      clearTimeout(timer);
      const buf = new Uint8Array(got);
      let off = 0;
      for (const c of chunks) { buf.set(c, off); off += c.length; }
      return buf;
    } catch (e) {
      lastErr = e;
      clearTimeout(timer);
      try { ac.abort(); } catch {}
    }
  }
  throw lastErr || new Error("下载失败");
}

// 视频地址：本地 server 直接用接口路径；在线版走浏览器本地存储（blob URL）
async function recordVideoSrc(id) {
  if (window.TT_LOCAL_STORE) return await window.TT_LOCAL_STORE.videoURL(id);
  return `/api/records/${id}/video`;
}

const $ = (id) => document.getElementById(id);
const video = $("video");
const overlay = $("overlay");

const COLORS = {
  accent: "#F44D19",
  accentBright: "#FF8A3D",
  ok: "#0E9F6E",
  near: "#B67600",
  bad: "#DC3B52",
  info: "#2B7FD0",
  text: "#181C22",
  bgPill: "rgba(255, 255, 255, 0.93)",
};

const S = {
  records: [],
  rec: null,          // {id, meta, frameTimes[], raw{}, pts{}}
  frames: [],         // 裁剪后 [{t, g}]
  analysis: null,     // {frames, data, cyclesRes, summary, clips, findings, settings}
  cur: 0,             // 当前帧（S.frames 下标）
  selPt: "knee",
  hoverPt: null,
  pointerNorm: null,
  pointerPx: null,
  pointerInVideo: false,
  drag: null,
  picking: false,
  undo: [],
  playing: false,
  scanning: false,
  landmarker: null,
  landmarkerModel: "",
  quality: null,
  chartGeom: null,
  chartHoverIdx: null,
  chartDragging: false,
  timelineDragging: false,
  cmp: null,
  cmpSpeed: 0.5,
  cmpPaused: false,
  cmpPhaseDeg: 0,
  activeWb: null,
  tourIdx: -1,
  tourOpenedWb: false,
};

// ---------- 小工具 ----------
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const round = (v, n = 4) => Number(v.toFixed(n));
const fmt1 = (v) => (v == null || !isFinite(v) ? "—" : Number(v).toFixed(1));
const safeName = (s) => String(s || "record").replace(/[\\/:*?"<>|]/g, "_").slice(0, 40);

function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function download(filename, text, mime = "text/plain") {
  const blob = new Blob([text], { type: mime + ";charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

function stamp() {
  const d = new Date(), p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

async function api(path, opts = {}) {
  const r = await fetch(path, opts);
  if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
  return r.json();
}

function showToast(msg, type = "info", ms = 2600) {
  const host = $("toastContainer");
  if (!host) return;
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  el.textContent = msg;
  host.appendChild(el);
  setTimeout(() => {
    el.classList.add("out");
    setTimeout(() => el.remove(), 240);
  }, ms);
}

function setPipelineBanner(visible, step = "", meta = "", pct = 0) {
  const box = $("deckPipeline");
  const beam = $("scanBeam");
  if (box) box.hidden = !visible;
  if (beam) beam.hidden = !visible;
  document.body.classList.toggle("pipeline-active", !!visible);
  if (!visible) return;
  if ($("pipelineStep")) $("pipelineStep").textContent = step;
  if ($("pipelineMeta")) $("pipelineMeta").textContent = meta;
  if ($("pipelineFill")) $("pipelineFill").style.width = `${clamp(pct, 0, 100)}%`;
}

function updateUndoBadge() {
  const el = $("undoCount");
  if (el) el.textContent = String(S.undo.length);
  if ($("btnUndo")) $("btnUndo").disabled = S.undo.length === 0;
}

function syncSegGroup(groupId, value) {
  const g = $(groupId);
  if (!g) return;
  g.querySelectorAll("button[data-val]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.val === String(value));
  });
}

function bindSegGroup(groupId, onPick) {
  const g = $(groupId);
  if (!g) return;
  g.querySelectorAll("button[data-val]").forEach((btn) => {
    btn.addEventListener("click", () => {
      syncSegGroup(groupId, btn.dataset.val);
      onPick(btn.dataset.val);
    });
  });
}

function updateTopbarPreset() {
  const pill = $("topbarPresetPill");
  if (!pill) return;
  if (!S.rec) { pill.hidden = true; return; }
  const st = fitSettings(S.rec.meta);
  const dTxt = st.discipline === "tt" ? "TT / 铁三" : "大组公路";
  pill.textContent = `${dTxt} · ${styleLabel(st.discipline, st.style)}`;
  pill.hidden = false;
}

function updateBBStatusUI() {
  const bb = S.rec?.meta?.bb;
  const info = $("bbInfo");
  const dot = $("bbDot");
  const coords = $("bbCoords");
  const btn = $("btnPickBB");
  if (bb) {
    if (info) { info.textContent = "已标定"; info.classList.add("ok"); }
    if (dot) dot.classList.add("ok");
    if (btn) btn.classList.remove("needs-pick");
    if (coords) coords.textContent = `X ${(bb.x * 100).toFixed(1)}% · Y ${(bb.y * 100).toFixed(1)}%`;
  } else {
    if (info) { info.textContent = "未标定"; info.classList.remove("ok"); }
    if (dot) dot.classList.remove("ok");
    if (btn) btn.classList.add("needs-pick");
    if (coords) coords.textContent = "必选 · 点击标定分圈中心";
  }
  updateStepper();
}

// ---------- 四合一工作台抽屉 & 顶部四步流程条 ----------
function openWorkbench(tabName, opts = {}) {
  const drawer = $("wbDrawer");
  const closeBtn = $("wbCloseBtn");
  if (!drawer) return;
  const next = tabName && S.activeWb === tabName && !opts.forceOpen ? null : tabName;
  S.activeWb = next;
  document.querySelectorAll(".wb-tab[data-wb]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.wb === next);
    btn.setAttribute("aria-selected", btn.dataset.wb === next ? "true" : "false");
  });
  document.querySelectorAll(".wb-pane[data-pane]").forEach((pane) => {
    pane.hidden = pane.dataset.pane !== next;
  });
  drawer.hidden = !next;
  if (closeBtn) closeBtn.hidden = !next;
  if (next === "setup") renderFrameGeo();
  requestAnimationFrame(() => {
    drawOverlay();
    drawTimeline();
    if (S.tourIdx >= 0) positionTourStep(S.tourIdx);
  });
}

function updateWorkbenchBadges() {
  const ptsEl = $("wbBadgePts");
  if (ptsEl) {
    const undoPart = S.undo.length ? ` · 撤销${S.undo.length}` : "";
    ptsEl.textContent = `${POINT_LABELS[S.selPt] || "膝"}${undoPart}`;
  }
  const clipEl = $("wbBadgeClip");
  if (clipEl) clipEl.textContent = S.frames.length ? `${S.frames.length} 帧` : "待扫描";
  const modelEl = $("wbBadgeModel");
  if (modelEl) {
    const mv = ($("selModel")?.value || "full");
    modelEl.textContent = mv[0].toUpperCase() + mv.slice(1);
  }
  const setupEl = $("wbBadgeSetup");
  if (setupEl) {
    const fg = S.rec?.meta?.frameGeo;
    const pw = S.rec?.meta?.setup?.power;
    if (fg?.modelName) setupEl.textContent = `${fg.modelName}${pw ? " · " + pw : ""}`;
    else if (pw) setupEl.textContent = pw;
    else setupEl.textContent = "可选 / JSON";
  }
}

function updateStepper() {
  const nav = $("studioStepper");
  if (!nav || !S.rec) return;
  const st = fitSettings(S.rec.meta);
  const discTxt = st.discipline === "tt" ? "TT / 铁三" : "大组公路";
  const setStep = (key, cls, txt) => {
    const btn = nav.querySelector(`[data-step="${key}"]`);
    if (btn) {
      btn.classList.remove("done", "warn");
      if (cls) btn.classList.add(cls);
    }
    const mapId = { preset: "stepPresetText", detect: "stepDetectText", bb: "stepBBText", report: "stepReportText" };
    const em = $(mapId[key]);
    if (em) em.textContent = txt;
  };
  setStep("preset", "done", `${discTxt} · ${styleLabel(st.discipline, st.style)}`);
  const hasLm = Object.keys(S.rec.pts || {}).length > 0 || Object.keys(S.rec.raw || {}).length > 0;
  setStep("detect", hasLm ? "done" : "warn", hasLm ? `已追踪 ${S.frames.length || S.rec.frameTimes.length} 帧` : "待自动识别");
  setStep("bb", S.rec.meta.bb ? "done" : "warn", S.rec.meta.bb ? "已标定完成" : "待标定 · 点此");
  const nValid = S.analysis?.summary?.nValid ?? 0;
  const nCycles = S.analysis?.summary?.nCycles ?? 0;
  setStep("report", nValid >= 3 ? "done" : "", nValid >= 3 ? `${nValid}/${nCycles} 有效圈 · 可导出` : (nCycles ? `${nValid}/${nCycles} 有效圈` : "等待分圈"));
}

function flashStage() {
  const wrap = $("videoWrap");
  if (!wrap) return;
  wrap.classList.remove("stage-flash");
  void wrap.offsetWidth;
  wrap.classList.add("stage-flash");
}

function statusColor(status) {
  if (status === "ok") return COLORS.ok;
  if (status === "near") return COLORS.near;
  if (status === "out" || status === "bad") return COLORS.bad;
  return COLORS.accent;
}

function isPhaseRelevantForMetric(mk, pd) {
  if (pd == null || !isFinite(pd)) return true;
  if (mk === "kneeInterior") return pd >= 115 && pd <= 245;
  if (mk === "hipAngle") return pd >= 300 || pd <= 65;
  return true;
}

function metricRangeColor(mk, val) {
  if (val == null || !isFinite(val) || !S.rec) return COLORS.accent;
  const pd = crankPhaseDegAt(S.cur);
  if (!isPhaseRelevantForMetric(mk, pd)) return COLORS.info;
  const st = fitSettings(S.rec.meta);
  const range = getRange(st.discipline, st.style, mk);
  if (!range) return COLORS.accent;
  const j = judgeValue(val, range);
  return j ? statusColor(j.status) : COLORS.accent;
}

// ---------- 视图切换 ----------
function showView(v) {
  $("view-home").hidden = v !== "home";
  $("view-record").hidden = v !== "record";
  $("view-compare").hidden = v !== "compare";
  $("btnHome").hidden = v === "home";
  if ($("topbarDivider")) $("topbarDivider").hidden = v === "home";
  if (v === "home" && $("curName")) $("curName").textContent = "";
  if ($("topbarPresetPill")) $("topbarPresetPill").hidden = v !== "record";
  if ($("btnTour")) $("btnTour").hidden = v !== "record";
  $("btnExportCsv").hidden = v !== "record";
  $("btnExportReport").hidden = v !== "record";
  $("btnCompare").hidden = v !== "record";
  if (v !== "record") {
    video.pause();
    S.playing = false;
    $("btnPlay").textContent = "▶ 播放";
    if (S.tourIdx >= 0) closeTour(false);
  }
  if (v !== "compare" && S.cmp) {
    stopCompare();
  }
}

// ---------- 首页 ----------
async function loadRecords() {
  try {
    S.records = await api("/api/records");
  } catch (e) {
    S.records = [];
    showToast("加载记录列表失败：" + e.message, "warn");
  }
  if ($("recCount")) $("recCount").textContent = String(S.records.length);
  const box = $("recList");
  if (!S.records.length) {
    box.innerHTML = `<div class="empty-lib">
      <svg viewBox="0 0 28 28" width="28" height="28" fill="none"><rect x="3" y="6" width="16" height="16" rx="3" stroke="currentColor" stroke-width="1.6"/><path d="M19 11l6-3.5v13L19 17" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>
      <div><b>还没有历史分析记录</b><span class="small">拖入一段侧面踩踏视频到上方采集区，几秒钟内即可生成专业评估报告。</span></div>
    </div>`;
    return;
  }
  box.innerHTML = "";
  S.records.forEach((r, idx) => {
    const el = document.createElement("div");
    el.className = "rec-card";
    el.style.animationDelay = `${Math.min(idx * 40, 240)}ms`;
    const dt = new Date(r.createdAt).toLocaleString("zh-CN", { hour12: false });
    const discTxt = r.discipline ? `${r.discipline === "tt" ? "TT / 铁三" : "大组公路"}${r.style ? " · " + styleLabel(r.discipline, r.style) : ""}` : "";
    const tags = [];
    if (discTxt) tags.push(`<span class="rec-tag accent">${escapeHtml(discTxt)}</span>`);
    if (r.hasBB) tags.push(`<span class="rec-tag ok">已标定五通</span>`);
    else if (r.hasLandmarks) tags.push(`<span class="rec-tag warn">待标定五通</span>`);
    if (r.duration) tags.push(`<span class="rec-tag">${Number(r.duration).toFixed(1)}s</span>`);
    if (r.power) tags.push(`<span class="rec-tag">${escapeHtml(r.power)}</span>`);
    if (r.cadence) tags.push(`<span class="rec-tag">${escapeHtml(r.cadence)}</span>`);
    if (r.bike) tags.push(`<span class="rec-tag">${escapeHtml(r.bike)}</span>`);
    if (!tags.length) tags.push(`<span class="rec-tag">${r.hasVideo ? "已上传视频" : "无视频"}</span>`);

    el.innerHTML = `
      <div class="rec-card-top">
        <div>
          <div class="rec-card-title">${escapeHtml(r.name)}</div>
          <div class="rec-card-date">${dt}</div>
        </div>
      </div>
      <div class="rec-tags">${tags.join("")}</div>
      <div class="rec-card-foot">
        <span class="rec-open-link">进入工作台 →</span>
        <button type="button" class="btn-ghost btn-sm danger-text rec-del-btn">删除</button>
      </div>`;
    el.onclick = (e) => {
      if (e.target.closest(".rec-del-btn")) return;
      openRecord(r.id);
    };
    el.querySelector(".rec-del-btn").onclick = async (e) => {
      e.stopPropagation();
      if (!confirm(`确定删除「${r.name}」？\n原片缓存、关键点与全部数据都将永久删除。`)) return;
      await fetch("/api/records/" + r.id, { method: "DELETE" });
      showToast(`已删除记录「${r.name}」`, "info");
      loadRecords();
    };
    box.appendChild(el);
  });
}

// ---------- 新建记录：拖入视频 ----------
const dropZone = $("dropZone");
const inpFile = $("inpFile");
$("btnPickFile").onclick = () => inpFile.click();
inpFile.onchange = () => { const f = inpFile.files[0]; inpFile.value = ""; if (f) startCreate(f); };
for (const ev of ["dragenter", "dragover"]) {
  dropZone.addEventListener(ev, (e) => { e.preventDefault(); dropZone.classList.add("over"); });
}
dropZone.addEventListener("dragleave", () => dropZone.classList.remove("over"));
dropZone.addEventListener("drop", (e) => {
  e.preventDefault(); dropZone.classList.remove("over");
  const f = e.dataTransfer?.files?.[0];
  if (f) startCreate(f);
});

async function startCreate(file) {
  const st = $("createStatus");
  const prog = $("uploadProgress");
  const ext = (file.name.split(".").pop() || "mp4").toLowerCase();
  if (!["mp4", "mov", "m4v", "webm", "mkv"].includes(ext)) {
    st.textContent = "仅支持 MP4 / MOV / WebM / MKV 格式视频。";
    return;
  }
  const name = file.name.replace(/\.[^.]+$/, "") || "未命名记录";
  st.textContent = `正在导入视频（${(file.size / 1048576).toFixed(1)} MB）…`;
  if (prog) prog.hidden = false;
  try {
    const meta = await api("/api/records", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name }),
    });
    let up = null;
    try {
      up = await fetch(`/api/records/${meta.id}/video?ext=${ext}`, { method: "POST", body: file });
    } catch { up = null; }
    if (!up || !up.ok) {
      await fetch("/api/records/" + meta.id, { method: "DELETE" }).catch(() => {});
      throw new Error(`视频保存失败（${(file.size / 1048576).toFixed(1)} MB）。请检查文件或剪短后重试。`);
    }
    st.textContent = "保存完成，正在初始化分析工作台…";
    await openRecord(meta.id);
    st.textContent = "";
  } catch (e) {
    st.textContent = "导入失败：" + e.message;
  } finally {
    if (prog) prog.hidden = true;
  }
}

$("btnHome").onclick = () => { S.rec = null; showView("home"); loadRecords(); };
if ($("brandHomeTrigger")) $("brandHomeTrigger").onclick = () => { S.rec = null; showView("home"); loadRecords(); };

// ---------- 打开记录 ----------
let recToken = 0;
async function openRecord(id) {
  const token = ++recToken;
  const r = await api("/api/records/" + id);
  if (token !== recToken) return;
  const rec = { id, meta: r.meta, frameTimes: [], raw: {}, pts: {} };
  if (r.landmarks) {
    rec.frameTimes = r.landmarks.frameTimes || [];
    rec.raw = r.landmarks.raw || {};
    rec.pts = r.landmarks.pts || {};
  }
  if (!rec.meta.videoFile) {
    $("createStatus").textContent = "该记录缺少视频文件（上次上传中断），请重新新建。";
    showView("home");
    loadRecords();
    return;
  }
  S.rec = rec;
  S.analysis = null;
  S.undo = [];
  S.selPt = "knee";
  S.hoverPt = null;
  S.cur = 0;
  S.quality = null;
  S.chartHoverIdx = null;
  updateUndoBadge();

  $("curName").textContent = rec.meta.name || "未命名记录";
  $("inpRecName").value = rec.meta.name || "";
  $("selLeg").value = rec.meta.nearLeg || "";
  syncSegGroup("legSwitch", rec.meta.nearLeg || "");

  const initSet = fitSettings(rec.meta);
  rec.meta.discipline = initSet.discipline;
  rec.meta.style = initSet.style;
  $("selDiscipline").value = initSet.discipline;
  $("selStyle").value = initSet.style;
  syncSegGroup("discSwitch", initSet.discipline);
  syncSegGroup("styleSwitch", initSet.style);
  updateStyleNote();
  updateTopbarPreset();

  renderFrameGeo();
  $("fgStatus").textContent = rec.meta.frameGeo ? "已载入车设参数（来自 Frame Geo 工程）" : "支持直接将导出的 Frame-Geo.json 拖到此卡片。";
  const st = rec.meta.setup || {};
  $("inpDistance").value = st.raceDistance || "";
  $("inpPower").value = st.power || "";
  $("inpCadence").value = st.cadence || "";
  $("inpFeeling").value = st.feeling || "";
  $("inpSetup").value = st.bikeConfig || "";

  $("pickHint").hidden = true;
  S.picking = false;
  overlay.style.cursor = "";
  $("detectStatus").textContent = (Object.keys(rec.pts).length || Object.keys(rec.raw).length)
    ? "已具备关键点追踪数据；如遇遮挡或需更高精度，可切换上方模型重跑。"
    : "等待自动识别骨架…";
  $("detectProg").hidden = true;
  $("qualityBox").textContent = "还没有检测数据。";
  $("findList").innerHTML = "";
  $("tblCycles").innerHTML = "";
  $("tblSummary").innerHTML = "";
  $("scanInfo").textContent = "";
  setPipelineBanner(false);
  updateBBStatusUI();

  showView("record");
  video.pause();
  S.playing = false;
  $("btnPlay").textContent = "▶ 播放";
  video.src = await recordVideoSrc(id);

  await new Promise((res) => {
    if (video.readyState >= 1) return res();
    video.addEventListener("loadedmetadata", res, { once: true });
    video.addEventListener("error", res, { once: true });
  });
  if (token !== recToken) return;

  const meta = rec.meta;
  if (video.videoWidth) {
    const vinfo = {
      ...(meta.video || {}),
      width: video.videoWidth,
      height: video.videoHeight,
      duration: video.duration || meta.video?.duration || 0,
    };
    if (!meta.video || meta.video.width !== vinfo.width || meta.video.height !== vinfo.height || Math.abs((meta.video.duration || 0) - vinfo.duration) > 0.01) {
      meta.video = vinfo;
      saveMeta();
    }
  }

  const dur = meta.video?.duration || 0;
  for (const el of [$("rngStart"), $("rngEnd")]) { el.max = dur; el.step = 0.01; }
  $("rngStart").value = meta.clipStart ?? 0;
  $("rngEnd").value = meta.clipEnd ?? dur;
  updateClipLabels();

  if (!rec.frameTimes.length) {
    await scanFrameTimes(token);
  } else {
    setupClip();
  }
  if (token !== recToken) return;
  updateBBStatusUI();
  reanalyze();

  const hasLm = Object.keys(rec.pts).length > 0 || Object.keys(rec.raw).length > 0;
  if (!hasLm && !detecting) {
    await runDetect({ auto: true });
    if (token !== recToken) return;
    await goFrame(0);
  }
  if (!S.rec?.meta?.bb && localStorage.getItem(TOUR_KEY)) {
    startPickBB();
  }
  computeQuality();
  updateWorkbenchBadges();
  updateStepper();
  if (!localStorage.getItem(TOUR_KEY) && !S.scanning && !detecting) {
    setTimeout(() => { if (S.rec && !$("view-record").hidden) startTour(false); }, 320);
  }
}

async function scanFrameTimes(token) {
  if (!video.requestVideoFrameCallback) {
    const dur = video.duration || 0;
    const arr = [];
    for (let t = 0; t < dur; t += 1 / 30) arr.push(t);
    S.rec.frameTimes = arr;
    S.rec.meta.video = { ...(S.rec.meta.video || {}), fps: 30 };
    saveLandmarks();
    saveMeta();
  } else {
    S.scanning = true;
    setPipelineBanner(true, "第 1/2 步 · 扫描视频帧时间戳", "初始化…", 2);
    $("scanInfo").textContent = "正在扫描视频帧时间戳（保持页面在前台）…";
    video.currentTime = 0;
    video.muted = true;
    const times = [];
    let last = -1;
    await new Promise((resolve) => {
      let stopped = false;
      let lastT = -1, still = 0;
      const finish = () => {
        if (stopped) return;
        stopped = true;
        S.scanning = false;
        clearInterval(wd);
        video.onended = null;
        resolve();
      };
      const onFrame = (now, meta) => {
        if (stopped) return;
        if (meta.mediaTime > last + 1e-6) { times.push(meta.mediaTime); last = meta.mediaTime; }
        video.requestVideoFrameCallback(onFrame);
      };
      video.onended = finish;
      video.requestVideoFrameCallback(onFrame);
      const wd = setInterval(() => {
        const dur = video.duration || 0;
        if (video.ended || (dur > 0 && video.currentTime >= dur - 0.01)) { finish("ended"); return; }
        if (dur > 0) {
          const pct = (video.currentTime / dur) * 100;
          setPipelineBanner(true, "第 1/2 步 · 扫描视频帧时间戳", `${video.currentTime.toFixed(1)}s / ${dur.toFixed(1)}s`, pct);
          $("scanInfo").textContent = `扫描帧时间戳… ${video.currentTime.toFixed(1)}s / ${dur.toFixed(1)}s`;
        }
        if (video.paused && !video.ended) { video.play().catch(() => {}); }
        if (Math.abs(video.currentTime - lastT) < 1e-4) { still++; if (still >= 300) finish("stuck60s"); }
        else { still = 0; }
        lastT = video.currentTime;
      }, 200);
      video.play().catch((e) => finish("playErr:" + (e?.name || e)));
    });
    video.pause();
    setPipelineBanner(false);
    if (token !== recToken) return;
    const lastT2 = times[times.length - 1] || 0;
    const dur = video.duration || lastT2;
    const gotFps = times.length > 1 ? (times.length - 1) / (lastT2 - times[0]) : 0;
    const bad = times.length === 0 ? "一帧都没扫到"
      : lastT2 < dur - 1 ? `只扫到 ${lastT2.toFixed(1)}s / 共 ${dur.toFixed(1)}s`
      : gotFps < 5 ? `只扫到 ${times.length} 帧（${gotFps.toFixed(1)} fps）`
      : "";
    if (bad) {
      S.rec.frameTimes = [];
      $("scanInfo").textContent = `扫描未完成（${bad}），请重新打开记录再试。`;
      saveLandmarks();
      setupClip();
      return;
    }
    S.rec.frameTimes = times;
    S.rec.meta.video = { ...(S.rec.meta.video || {}), duration: dur, fps: round(gotFps, 2) };
    $("scanInfo").textContent = `扫描完成：${times.length} 帧（${gotFps.toFixed(1)} fps）`;
    saveLandmarks();
    saveMeta();
  }
  setupClip();
}

function updateClipLabels() {
  $("clipStartLbl").textContent = Number($("rngStart").value).toFixed(2);
  $("clipEndLbl").textContent = Number($("rngEnd").value).toFixed(2);
}
$("rngStart").oninput = updateClipLabels;
$("rngEnd").oninput = updateClipLabels;
$("btnApplyClip").onclick = () => {
  if (!S.rec) return;
  let a = Number($("rngStart").value), b = Number($("rngEnd").value);
  if (b <= a) {
    b = Math.min(a + 0.5, S.rec.meta.video?.duration || a + 0.5);
    $("rngEnd").value = b;
    updateClipLabels();
  }
  S.rec.meta.clipStart = a;
  S.rec.meta.clipEnd = b;
  saveMeta();
  setupClip();
  reanalyze();
  computeQuality();
  showToast(`已应用裁剪区间：${a.toFixed(2)}s – ${b.toFixed(2)}s`, "ok");
};

function setupClip() {
  const rec = S.rec;
  const ft = rec.frameTimes;
  if (!ft.length) { S.frames = []; return; }
  const dur = rec.meta.video?.duration || ft[ft.length - 1];
  let a = rec.meta.clipStart ?? 0, b = rec.meta.clipEnd ?? dur;
  if (!(b > a)) { a = 0; b = dur; }
  const eps = 1e-4;
  const gs = [];
  for (let g = 0; g < ft.length; g++) if (ft[g] >= a - eps && ft[g] <= b + eps) gs.push(g);
  S.frames = gs.map((g) => ({ t: ft[g], g }));
  S.cur = clamp(S.cur, 0, Math.max(0, S.frames.length - 1));
  $("clipInfo").textContent = S.frames.length ? `${S.frames.length} 帧参与分析` : "区间内没有帧";
}

// ---------- 核心分析 ----------
function clonePts(p) {
  if (!p) return {};
  const o = {};
  for (const k of POINT_KEYS) if (p[k]) o[k] = { ...p[k] };
  return o;
}

function reanalyze() {
  if (!S.rec) return;
  if (!S.frames.length) { S.analysis = null; renderAll(); return; }
  const meta = S.rec.meta;
  const W = meta.video?.width || video.videoWidth || 1280;
  const H = meta.video?.height || video.videoHeight || 720;
  const frames = S.frames.map((f) => ({ t: f.t, g: f.g, pts: clonePts(S.rec.pts[f.g]) }));
  const data = buildFrameData(frames, W, H);
  const bbPx = meta.bb ? { x: meta.bb.x * W, y: meta.bb.y * H } : null;
  const cyclesRes = findCycles(frames, data, bbPx);
  const summary = summarize(cyclesRes.cycles || []);
  const clips = cleanClips(data);
  const settings = fitSettings(meta);
  const findings = generateFindings({ frames, data, cyclesRes, summary, clips, settings });
  S.analysis = { frames, data, cyclesRes, summary, clips, findings, settings };
  renderAll();
}

// ---------- 渲染入口 ----------
function renderAll() {
  updateVideoInfo();
  updateFrameInfo();
  updateStageHud();
  drawOverlay();
  drawTimeline();
  renderPtList();
  renderCycles();
  renderSummary();
  renderFindings();
  drawChart();
  updateWorkbenchBadges();
  updateStepper();
}

function curPts() {
  if (S.analysis && S.analysis.frames[S.cur]) return S.analysis.frames[S.cur].pts;
  const f = S.frames[S.cur];
  return f ? (S.rec.pts[f.g] || {}) : {};
}

function updateVideoInfo() {
  const meta = S.rec?.meta;
  if (!meta) return;
  const v = meta.video || {};
  const leg = meta.nearLeg === "left" ? "左侧" : meta.nearLeg === "right" ? "右侧" : "自动";
  let cyc = "";
  if (S.analysis?.cyclesRes?.ok) {
    cyc = ` · 有效周期 ${S.analysis.summary.nValid}/${S.analysis.summary.nCycles} 圈`;
  }
  $("videoInfo").textContent = `${v.width || "?"}×${v.height || "?"} · ${v.fps ? Number(v.fps).toFixed(1) : "?"} fps · 近侧腿：${leg}${cyc}`;
}

function updateFrameInfo() {
  const n = S.frames.length;
  if (!n) { $("frameInfo").textContent = "等待视频帧"; return; }
  const t = S.frames[S.cur].t;
  let cyc = "";
  if (S.analysis) {
    const cs = S.analysis.cyclesRes.cycles || [];
    for (let i = 0; i < cs.length; i++) {
      if (S.cur >= cs[i].startIdx && S.cur <= cs[i].endIdx) { cyc = ` · C${i + 1}${cs[i].valid ? "" : "(无效)"}`; break; }
    }
  }
  const d = S.analysis?.data?.[S.cur];
  const cleanTxt = d ? (d.clean ? "" : " · 插值") : "";
  $("frameInfo").textContent = `#${S.cur + 1}/${n} · ${t.toFixed(3)}s${cyc}${cleanTxt}`;
}

function crankPhaseDegAt(idx) {
  const ph = S.analysis?.cyclesRes?.phase?.[idx];
  if (ph == null || !isFinite(ph)) return null;
  // atan2 gives -PI/2 at TDC (12 o'clock). Convert clockwise from TDC -> [0, 360)
  const dir = S.analysis?.cyclesRes?.direction || 1;
  let deg = ((ph + Math.PI / 2) * dir * 180) / Math.PI;
  deg = ((deg % 360) + 360) % 360;
  return deg;
}

function phaseStageName(deg) {
  if (deg >= 340 || deg <= 20) return "TDC 上止点";
  if (deg >= 70 && deg <= 110) return "3点钟发力";
  if (deg >= 160 && deg <= 200) return "BDC 下止点";
  if (deg >= 250 && deg <= 290) return "9点钟提拉";
  return "";
}

function updateStageHud() {
  const hud = $("stageHud");
  if (!hud) return;
  const d = S.analysis?.data?.[S.cur];
  if (!d || !S.rec) { hud.hidden = true; return; }
  const st = fitSettings(S.rec.meta);
  let hasAny = false;
  const pd = crankPhaseDegAt(S.cur);
  for (const mk of ["kneeInterior", "hipAngle", "torsoIncline", "elbowAngle"]) {
    const item = hud.querySelector(`[data-hud="${mk}"]`);
    if (!item) continue;
    const v = d.m[mk];
    const valEl = item.querySelector(".hud-v");
    item.classList.remove("ok", "near", "bad");
    if (v != null && isFinite(v)) {
      hasAny = true;
      valEl.textContent = v.toFixed(1) + "°";
      if (isPhaseRelevantForMetric(mk, pd)) {
        const range = getRange(st.discipline, st.style, mk);
        const j = judgeValue(v, range);
        if (j) item.classList.add(j.status === "out" ? "bad" : j.status);
      }
    } else {
      valEl.textContent = "—";
    }
  }
  const pEl = $("hudPhase");
  if (pEl) {
    pEl.textContent = pd != null ? `${Math.round(pd)}°` : "未标定";
  }
  hud.hidden = !hasAny;
}

// ---------- 几何与视频映射 ----------
function elContentRect(videoEl, hostEl) {
  const wrap = hostEl.getBoundingClientRect();
  const r = videoEl.getBoundingClientRect();
  const vw = videoEl.videoWidth || 16, vh = videoEl.videoHeight || 9;
  const s = Math.min(r.width / vw, r.height / vh);
  const w = vw * s, h = vh * s;
  return {
    x: r.left - wrap.left + (r.width - w) / 2,
    y: r.top - wrap.top + (r.height - h) / 2,
    w, h,
    wrapW: wrap.width,
    wrapH: wrap.height,
  };
}
const videoContentRect = () => elContentRect(video, $("videoWrap"));

function medianCrankRadiusPx(frames, bb, X, Y) {
  if (!bb) return 0;
  const bx = X(bb.x), by = Y(bb.y);
  const ds = [];
  for (let i = 0; i < frames.length; i++) {
    const p = frames[i].pts?.pedal;
    if (p?.valid && p.source !== "interp") {
      ds.push(Math.hypot(X(p.x) - bx, Y(p.y) - by));
    }
  }
  if (!ds.length) return 0;
  ds.sort((a, b) => a - b);
  return ds[Math.floor(ds.length / 2)];
}

// ---------- Canvas 绘制工具：角度弧 / 胶囊标签 / 骨架 / 放大镜 ----------
function drawPill(ctx, text, cx, cy, borderColor, textColor, R) {
  ctx.save();
  ctx.font = '600 11.2px "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif';
  const tw = ctx.measureText(text).width;
  const pw = tw + 13, ph = 21;
  const minX = R.x + pw / 2 + 4, maxX = R.x + R.w - pw / 2 - 4;
  const minY = R.y + ph / 2 + 4, maxY = R.y + R.h - ph / 2 - 4;
  const x = clamp(cx, Math.min(minX, maxX), Math.max(minX, maxX)) - pw / 2;
  const y = clamp(cy, Math.min(minY, maxY), Math.max(minY, maxY)) - ph / 2;
  const rad = 6;
  ctx.beginPath();
  ctx.roundRect(x, y, pw, ph, rad);
  ctx.fillStyle = COLORS.bgPill;
  ctx.fill();
  ctx.strokeStyle = borderColor;
  ctx.lineWidth = 1.1;
  ctx.stroke();
  ctx.fillStyle = textColor || COLORS.text;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, x + pw / 2, y + ph / 2 + 0.5);
  ctx.restore();
}

function drawAngleArc(ctx, a, b, c, deg, color, R, radius = 26) {
  if (!a || !b || !c || deg == null || !isFinite(deg)) return;
  const a1 = Math.atan2(a.y - b.y, a.x - b.x);
  const a2 = Math.atan2(c.y - b.y, c.x - b.x);
  let diff = a2 - a1;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  const anti = diff < 0;
  const mid = a1 + diff / 2;

  ctx.save();
  // Soft translucent sector fill
  ctx.beginPath();
  ctx.moveTo(b.x, b.y);
  ctx.arc(b.x, b.y, radius, a1, a2, anti);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.globalAlpha = 0.16;
  ctx.fill();

  // Crisp arc stroke
  ctx.globalAlpha = 0.95;
  ctx.beginPath();
  ctx.arc(b.x, b.y, radius, a1, a2, anti);
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.restore();

  const labelDist = radius + 24;
  const lx = b.x + Math.cos(mid) * labelDist;
  const ly = b.y + Math.sin(mid) * labelDist;
  drawPill(ctx, `${deg.toFixed(1)}°`, lx, ly, color, COLORS.text, R);
}

function drawTorsoInclineArc(ctx, hip, shoulder, deg, color, R) {
  if (!hip || !shoulder || deg == null || !isFinite(deg)) return;
  const sign = shoulder.x >= hip.x ? 1 : -1;
  const refLen = clamp(Math.hypot(shoulder.x - hip.x, shoulder.y - hip.y) * 0.6, 56, 120);
  const refPt = { x: hip.x + sign * refLen, y: hip.y };
  ctx.save();
  ctx.strokeStyle = color;
  ctx.globalAlpha = 0.55;
  ctx.lineWidth = 1.25;
  ctx.setLineDash([4, 4]);
  ctx.beginPath();
  ctx.moveTo(hip.x, hip.y);
  ctx.lineTo(refPt.x, refPt.y);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.restore();

  const a1 = Math.atan2(refPt.y - hip.y, refPt.x - hip.x);
  const a2 = Math.atan2(shoulder.y - hip.y, shoulder.x - hip.x);
  let diff = a2 - a1;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  const anti = diff < 0;
  const radius = 44;
  const mid = a1 + diff / 2;

  ctx.save();
  ctx.beginPath();
  ctx.arc(hip.x, hip.y, radius, a1, a2, anti);
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.8;
  ctx.stroke();
  ctx.restore();

  drawPill(ctx, `躯干 ${deg.toFixed(1)}°`, hip.x + Math.cos(mid) * (radius + 32), hip.y + Math.sin(mid) * (radius + 14) - 8, color, COLORS.text, R);
}

function drawSkeletonLayer(ctx, pts, X, Y, R, bb, opts = {}) {
  const { showSkel = true, showAngles = true, showTrail = false, frames = [], curIdx = 0, primaryColor = COLORS.accent, judgeFn = null } = opts;

  // Crank orbit & fading trail
  if (bb && showTrail) {
    const bx = X(bb.x), by = Y(bb.y);
    const rad = medianCrankRadiusPx(frames, bb, X, Y) || (pts.pedal?.valid ? Math.hypot(X(pts.pedal.x) - bx, Y(pts.pedal.y) - by) : 0);
    if (rad > 10) {
      ctx.save();
      ctx.strokeStyle = "rgba(182, 118, 0, 0.36)";
      ctx.lineWidth = 1.25;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.arc(bx, by, rad, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
      // TDC / BDC ticks
      ctx.strokeStyle = "rgba(182, 118, 0, 0.65)";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(bx, by - rad - 5); ctx.lineTo(bx, by - rad + 5);
      ctx.moveTo(bx, by + rad - 5); ctx.lineTo(bx, by + rad + 5);
      ctx.stroke();
      ctx.restore();
    }
    // 16-frame fading pedal trail
    if (frames.length) {
      const start = Math.max(0, curIdx - 16);
      for (let i = start + 1; i <= curIdx; i++) {
        const pa = frames[i - 1]?.pts?.pedal;
        const pb = frames[i]?.pts?.pedal;
        if (!pa?.valid || !pb?.valid) continue;
        const alpha = ((i - start) / 16) * 0.72;
        ctx.save();
        ctx.strokeStyle = `rgba(182, 118, 0, ${alpha.toFixed(3)})`;
        ctx.lineWidth = 1.5 + alpha * 2;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(X(pa.x), Y(pa.y));
        ctx.lineTo(X(pb.x), Y(pb.y));
        ctx.stroke();
        ctx.restore();
      }
    }
  }

  // BB precision reticle + crank arm
  if (bb) {
    const bx = X(bb.x), by = Y(bb.y);
    if (showSkel && pts.pedal?.valid) {
      ctx.save();
      ctx.strokeStyle = "rgba(182, 118, 0, 0.85)";
      ctx.lineWidth = 2.6;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(bx, by);
      ctx.lineTo(X(pts.pedal.x), Y(pts.pedal.y));
      ctx.stroke();
      ctx.restore();
    }
    ctx.save();
    ctx.strokeStyle = "rgba(182, 118, 0, 0.4)";
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.arc(bx, by, 13, 0, Math.PI * 2); ctx.stroke();
    ctx.strokeStyle = COLORS.near;
    ctx.lineWidth = 1.7;
    ctx.beginPath();
    ctx.moveTo(bx - 10, by); ctx.lineTo(bx + 10, by);
    ctx.moveTo(bx, by - 10); ctx.lineTo(bx, by + 10);
    ctx.stroke();
    ctx.beginPath(); ctx.arc(bx, by, 5, 0, Math.PI * 2); ctx.stroke();
    ctx.restore();
    drawPill(ctx, "BB", bx - 26, by + 16, COLORS.near, COLORS.near, R);
  }

  // Glowing Skeleton vectors
  if (showSkel) {
    const links = [
      ["shoulder", "elbow"], ["elbow", "wrist"], ["shoulder", "hip"],
      ["hip", "knee"], ["knee", "ankle"], ["ankle", "heel"], ["ankle", "ball"], ["heel", "ball"],
    ];
    ctx.save();
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    // Outer soft glow pass
    ctx.strokeStyle = primaryColor;
    ctx.globalAlpha = 0.24;
    ctx.lineWidth = 7;
    for (const [a, b] of links) {
      const pa = pts[a], pb = pts[b];
      if (pa?.valid && pb?.valid) {
        ctx.beginPath(); ctx.moveTo(X(pa.x), Y(pa.y)); ctx.lineTo(X(pb.x), Y(pb.y)); ctx.stroke();
      }
    }
    // Crisp inner core pass
    ctx.globalAlpha = 0.96;
    ctx.strokeStyle = primaryColor === COLORS.accent ? COLORS.accentBright : primaryColor;
    ctx.lineWidth = 2.4;
    for (const [a, b] of links) {
      const pa = pts[a], pb = pts[b];
      if (pa?.valid && pb?.valid) {
        ctx.beginPath(); ctx.moveTo(X(pa.x), Y(pa.y)); ctx.lineTo(X(pb.x), Y(pb.y)); ctx.stroke();
      }
    }
    ctx.restore();
  }

  // Biomechanical Angle Arcs
  if (showAngles) {
    const P = (k) => (pts[k]?.valid ? { x: X(pts[k].x), y: Y(pts[k].y) } : null);
    const hip = P("hip"), knee = P("knee"), ankle = P("ankle");
    const sh = P("shoulder"), el = P("elbow"), wr = P("wrist");
    const colOf = (mk, v) => (judgeFn ? judgeFn(mk, v) : primaryColor);

    if (hip && knee && ankle) {
      const d = angleDeg(hip, knee, ankle);
      drawAngleArc(ctx, hip, knee, ankle, d, colOf("kneeInterior", d), R, 28);
    }
    if (sh && hip && knee) {
      const d = angleDeg(sh, hip, knee);
      drawAngleArc(ctx, sh, hip, knee, d, colOf("hipAngle", d), R, 26);
    }
    if (sh && el && wr) {
      const d = angleDeg(sh, el, wr);
      drawAngleArc(ctx, sh, el, wr, d, colOf("elbowAngle", d), R, 22);
    }
    if (sh && hip) {
      const d = inclineDeg(hip, sh);
      drawTorsoInclineArc(ctx, hip, sh, d, colOf("torsoIncline", d), R);
    }
  }
}

function drawLoupe(ctx, R, W, H) {
  const active = (S.drag && S.pointerPx) || (S.picking && S.pointerInVideo && S.pointerPx);
  if (!active || !video.videoWidth || !video.videoHeight) return;

  const px = S.pointerPx.x, py = S.pointerPx.y;
  const zoom = 2.6;
  const radius = 58;
  const diam = radius * 2;
  const offset = 82;

  // Smart flip so loupe never clips outside canvas
  let lx = px + offset;
  let ly = py - offset;
  if (lx + radius + 8 > W) lx = px - offset;
  if (ly - radius - 8 < 0) ly = py + offset;
  lx = clamp(lx, radius + 8, W - radius - 8);
  ly = clamp(ly, radius + 8, H - radius - 8);

  // Source region in native video pixels
  const vw = video.videoWidth, vh = video.videoHeight;
  const cssToNativeX = vw / R.w;
  const cssToNativeY = vh / R.h;
  const nx = clamp((px - R.x) / R.w, 0, 1);
  const ny = clamp((py - R.y) / R.h, 0, 1);
  const srcW = (diam / zoom) * cssToNativeX;
  const srcH = (diam / zoom) * cssToNativeY;
  const rawSx = nx * vw - srcW / 2;
  const rawSy = ny * vh - srcH / 2;
  // Clamp without distorting aspect ratio
  const sx0 = clamp(rawSx, 0, vw);
  const sy0 = clamp(rawSy, 0, vh);
  const sx1 = clamp(rawSx + srcW, 0, vw);
  const sy1 = clamp(rawSy + srcH, 0, vh);
  const dx = lx - radius + ((sx0 - rawSx) / srcW) * diam;
  const dy = ly - radius + ((sy0 - rawSy) / srcH) * diam;
  const dw = ((sx1 - sx0) / srcW) * diam;
  const dh = ((sy1 - sy0) / srcH) * diam;

  const rimColor = S.picking ? COLORS.near : COLORS.accent;
  ctx.save();
  // Connector line
  ctx.strokeStyle = rimColor;
  ctx.globalAlpha = 0.45;
  ctx.lineWidth = 1;
  ctx.setLineDash([3, 3]);
  ctx.beginPath();
  ctx.moveTo(px, py);
  ctx.lineTo(lx, ly);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.globalAlpha = 1;

  // Drop shadow circle
  ctx.shadowColor = "rgba(0, 0, 0, 0.72)";
  ctx.shadowBlur = 18;
  ctx.beginPath();
  ctx.arc(lx, ly, radius, 0, Math.PI * 2);
  ctx.fillStyle = "#04070d";
  ctx.fill();
  ctx.shadowBlur = 0;

  // Clipped zoomed video frame
  ctx.save();
  ctx.beginPath();
  ctx.arc(lx, ly, radius - 1, 0, Math.PI * 2);
  ctx.clip();
  ctx.fillStyle = "#04070d";
  ctx.fillRect(lx - radius, ly - radius, diam, diam);
  if (sx1 > sx0 && sy1 > sy0) {
    ctx.drawImage(video, sx0, sy0, sx1 - sx0, sy1 - sy0, dx, dy, dw, dh);
  }
  // Precision optical crosshair
  ctx.strokeStyle = rimColor;
  ctx.lineWidth = 1;
  ctx.globalAlpha = 0.9;
  ctx.beginPath();
  ctx.moveTo(lx - radius, ly); ctx.lineTo(lx - 7, ly);
  ctx.moveTo(lx + 7, ly); ctx.lineTo(lx + radius, ly);
  ctx.moveTo(lx, ly - radius); ctx.lineTo(lx, ly - 7);
  ctx.moveTo(lx, ly + 7); ctx.lineTo(lx, ly + radius);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(lx, ly, 3, 0, Math.PI * 2);
  ctx.fillStyle = rimColor;
  ctx.fill();
  ctx.restore();

  // Outer rim glow
  ctx.strokeStyle = rimColor;
  ctx.lineWidth = 2.2;
  ctx.beginPath();
  ctx.arc(lx, ly, radius, 0, Math.PI * 2);
  ctx.stroke();

  // Caption pill
  const label = S.picking ? "2.6× 标定五通中心" : `2.6× 精调：${POINT_LABELS[S.drag.k] || ""}`;
  drawPill(ctx, label, lx, ly + radius + 14, rimColor, COLORS.text, { x: 0, y: 0, w: W, h: H });
  ctx.restore();
}

function drawOverlay() {
  const wrap = $("videoWrap");
  const W = wrap.clientWidth, H = wrap.clientHeight;
  if (!W || !H) return;
  const dpr = window.devicePixelRatio || 1;
  if (overlay.width !== Math.round(W * dpr) || overlay.height !== Math.round(H * dpr)) {
    overlay.width = Math.round(W * dpr);
    overlay.height = Math.round(H * dpr);
  }
  const ctx = overlay.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);
  if (!S.rec || !S.frames.length) return;
  const R = videoContentRect();
  if (!R.w) return;
  const X = (nx) => R.x + nx * R.w;
  const Y = (ny) => R.y + ny * R.h;

  const pts = curPts();
  const showSkel = $("chkSkel").checked;
  const showAngles = $("chkAngles") ? $("chkAngles").checked : true;
  const showTrail = $("chkTrail") ? $("chkTrail").checked : true;

  drawSkeletonLayer(ctx, pts, X, Y, R, S.rec.meta.bb, {
    showSkel,
    showAngles,
    showTrail,
    frames: S.analysis?.frames || [],
    curIdx: S.cur,
    primaryColor: COLORS.accent,
    judgeFn: metricRangeColor,
  });

  // Anatomical joint nodes
  for (const k of POINT_KEYS) {
    const p = pts[k];
    if (!p || !p.valid) continue;
    const cx = X(p.x), cy = Y(p.y);
    const isSel = k === S.selPt;
    const isHover = k === S.hoverPt;
    let color = COLORS.accent, fill = true;
    if (p.source === "manual") color = COLORS.ok;
    if (p.source === "interp") { color = COLORS.near; fill = false; }

    ctx.save();
    // Dark outer halo for instant contrast on any background
    ctx.beginPath();
    ctx.arc(cx, cy, isSel ? 7.5 : isHover ? 6.8 : 5.6, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(255, 255, 255, 0.88)";
    ctx.fill();

    ctx.beginPath();
    ctx.arc(cx, cy, isSel ? 5.5 : isHover ? 5 : 4.2, 0, Math.PI * 2);
    if (fill) { ctx.fillStyle = color; ctx.fill(); }
    ctx.strokeStyle = color;
    ctx.lineWidth = fill ? 1.4 : 2;
    ctx.stroke();

    if (isSel || isHover) {
      ctx.beginPath();
      ctx.arc(cx, cy, 11.5, 0, Math.PI * 2);
      ctx.strokeStyle = isSel ? "#181c22" : COLORS.accent;
      ctx.lineWidth = 1.6;
      ctx.globalAlpha = isSel ? 0.95 : 0.7;
      ctx.stroke();
      ctx.restore();
      const srcTag = p.source === "manual" ? "·手动" : p.source === "interp" ? "·插值" : "";
      drawPill(ctx, `${POINT_LABELS[k]}${srcTag}`, cx, cy - 22, color, COLORS.text, R);
    } else {
      ctx.restore();
    }
  }

  // Optical 2.6× Magnifier Loupe
  drawLoupe(ctx, R, W, H);
}

// ---------- 周期感知时间轴 Scrubber ----------
function drawTimeline() {
  const c = $("timelineCanvas");
  if (!c) return;
  const wrap = c.parentElement;
  const w = Math.max(200, wrap.clientWidth), h = 34;
  const dpr = window.devicePixelRatio || 1;
  if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) {
    c.width = Math.round(w * dpr);
    c.height = Math.round(h * dpr);
    c.style.height = h + "px";
  }
  const ctx = c.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  // Track background
  ctx.fillStyle = "rgba(255, 255, 255, 0.92)";
  ctx.beginPath(); ctx.roundRect(0, 6, w, 22, 6); ctx.fill();
  ctx.strokeStyle = "rgba(100, 109, 122, 0.16)";
  ctx.lineWidth = 1;
  ctx.stroke();

  const n = S.frames.length;
  if (!n) return;
  const posX = (idx) => (n <= 1 ? 0 : (idx / (n - 1)) * w);

  // Valid cycle emerald bands
  const cs = S.analysis?.cyclesRes?.cycles || [];
  cs.forEach((cy, i) => {
    const x1 = posX(cy.startIdx), x2 = posX(cy.endIdx);
    ctx.fillStyle = cy.valid ? "rgba(14, 159, 110, 0.22)" : "rgba(182, 118, 0, 0.15)";
    ctx.fillRect(x1, 7, Math.max(2, x2 - x1), 20);
    // TDC start tick
    ctx.strokeStyle = cy.valid ? "rgba(14, 159, 110, 0.72)" : "rgba(182, 118, 0, 0.65)";
    ctx.lineWidth = 1.2;
    ctx.beginPath(); ctx.moveTo(x1, 6); ctx.lineTo(x1, 28); ctx.stroke();
    if (x2 - x1 > 28) {
      ctx.fillStyle = cy.valid ? "#0e9f6e" : "#b67600";
      ctx.font = '700 9.5px "Cascadia Mono", Consolas, monospace';
      ctx.fillText(`C${i + 1}`, x1 + 4, 20.5);
    }
  });

  // Interpolated/unclean frame amber notches along bottom edge
  const data = S.analysis?.data || [];
  for (let i = 0; i < data.length; i++) {
    if (!data[i].clean) {
      const x = posX(i);
      ctx.fillStyle = "rgba(182, 118, 0, 0.72)";
      ctx.fillRect(x - 0.8, 25, 1.6, 3);
    }
  }

  // Playhead
  const px = clamp(posX(S.cur), 2, w - 2);
  ctx.strokeStyle = COLORS.bad;
  ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(px, 2); ctx.lineTo(px, 32); ctx.stroke();
  ctx.fillStyle = COLORS.bad;
  ctx.beginPath(); ctx.roundRect(px - 4, 1, 8, 6, 2); ctx.fill();
}

function timelineEventToIdx(e) {
  const c = $("timelineCanvas");
  const rect = c.getBoundingClientRect();
  const frac = clamp((e.clientX - rect.left) / Math.max(1, rect.width), 0, 1);
  return Math.round(frac * Math.max(0, S.frames.length - 1));
}

const tlCanvas = $("timelineCanvas");
const tlTip = $("timelineTooltip");
if (tlCanvas) {
  tlCanvas.addEventListener("mousedown", (e) => {
    if (!S.frames.length) return;
    S.timelineDragging = true;
    goFrame(timelineEventToIdx(e));
  });
  tlCanvas.addEventListener("mousemove", (e) => {
    if (!S.frames.length) return;
    const idx = timelineEventToIdx(e);
    if (S.timelineDragging) goFrame(idx);
    const rect = tlCanvas.getBoundingClientRect();
    const x = clamp(e.clientX - rect.left, 56, rect.width - 56);
    const t = S.frames[idx]?.t ?? 0;
    const cs = S.analysis?.cyclesRes?.cycles || [];
    let cyc = "";
    for (let i = 0; i < cs.length; i++) if (idx >= cs[i].startIdx && idx <= cs[i].endIdx) { cyc = ` · C${i + 1}`; break; }
    tlTip.textContent = `#${idx + 1} · ${t.toFixed(3)}s${cyc}`;
    tlTip.style.left = `${x}px`;
    tlTip.style.top = `-6px`;
    tlTip.hidden = false;
  });
  tlCanvas.addEventListener("mouseleave", () => { if (!S.timelineDragging) tlTip.hidden = true; });
  window.addEventListener("mouseup", () => { S.timelineDragging = false; });
}

// ---------- 关键点列表 ----------
function renderPtList() {
  const box = $("ptList");
  const pts = curPts();
  box.innerHTML = "";
  for (const k of POINT_KEYS) {
    const p = pts[k];
    let cls = "missing", txt = "缺";
    if (p && p.valid) {
      if (p.source === "manual") { cls = "manual"; txt = "手动"; }
      else if (p.source === "interp") { cls = "interp"; txt = "插值"; }
      else { cls = "ok"; txt = "自动"; }
    }
    const el = document.createElement("div");
    el.className = "pt" + (k === S.selPt ? " sel" : "");
    el.innerHTML = `<span class="dot ${cls}"></span><span>${POINT_LABELS[k]}</span><span class="pt-src">${txt}</span>`;
    el.onclick = () => { S.selPt = k; renderPtList(); updateWorkbenchBadges(); drawOverlay(); };
    box.appendChild(el);
  }
  updateWorkbenchBadges();
}

// ---------- 数据表 ----------
function renderCycles() {
  const t = $("tblCycles");
  if (!S.analysis) { t.innerHTML = ""; return; }
  const cs = S.analysis.cyclesRes.cycles || [];
  if (!cs.length) {
    t.innerHTML = `<tbody><tr><td class="muted">${escapeHtml(S.analysis.cyclesRes.reason || "还没分出圈")}</td></tr></tbody>`;
    return;
  }
  let html = `<thead><tr><th>圈</th><th>起(s)</th><th>止(s)</th><th>TDC</th><th>BDC</th><th>伸膝帧</th>
    <th>膝最大</th><th>膝最小</th><th>髋最小</th><th>肘最小</th><th>躯干</th><th>前臂</th><th>干净率</th><th>状态</th></tr></thead><tbody>`;
  cs.forEach((c, i) => {
    const ex = c.extremes;
    const mark = (v, clean) => (v == null ? "—" : fmt1(v) + (clean ? "" : " ⚠"));
    html += `<tr data-ci="${i}" class="${c.valid ? "" : "row-invalid"}">
      <td><b>C${i + 1}</b></td><td>${c.tStart.toFixed(3)}</td><td>${c.tEnd.toFixed(3)}</td>
      <td>#${c.tdcIdx + 1}</td><td>${c.bdcIdx != null ? "#" + (c.bdcIdx + 1) : "—"}</td><td>${c.maxKneeIdx != null ? "#" + (c.maxKneeIdx + 1) : "—"}</td>
      <td>${mark(ex.kneeInterior.max, ex.kneeInterior.maxClean)}</td><td>${mark(ex.kneeInterior.min, ex.kneeInterior.minClean)}</td>
      <td>${mark(ex.hipAngle.min, ex.hipAngle.minClean)}</td><td>${mark(ex.elbowAngle.min, ex.elbowAngle.minClean)}</td>
      <td>${mark(ex.torsoIncline.min, ex.torsoIncline.minClean)}</td><td>${mark(ex.forearmIncline.min, ex.forearmIncline.minClean)}</td>
      <td>${(c.coverage * 100).toFixed(0)}%</td><td>${c.valid ? '<span class="badge ok">有效</span>' : '<span class="badge near">无效</span>'}</td></tr>`;
  });
  html += `</tbody>`;
  t.innerHTML = html;
  t.querySelectorAll("tr[data-ci]").forEach((tr) => {
    tr.onclick = () => {
      const c = cs[+tr.dataset.ci];
      if (c.maxKneeIdx != null) { goFrame(c.maxKneeIdx); flashStage(); }
    };
  });
}

function renderSummary() {
  const t = $("tblSummary");
  if (!S.analysis) { t.innerHTML = ""; return; }
  const s = S.analysis.summary;
  const st = S.analysis.settings || { discipline: "road", style: "neutral" };
  let html = `<thead><tr><th>有效圈数</th><th>指标</th><th>最大值中位数</th><th>最大值范围</th><th>最小值中位数</th><th>最小值范围</th><th>对照参考</th></tr></thead><tbody>`;
  METRIC_KEYS.forEach((k, i) => {
    const m = s.metrics[k];
    const jd = JUDGED.find((j) => j.key === k);
    let judgeHtml = "—";
    if (jd) {
      const v = m?.[jd.pick]?.median;
      const range = getRange(st.discipline, st.style, k);
      const jv = judgeValue(v, range);
      if (range) {
        const cls = jv ? (jv.status === "out" ? "bad" : jv.status) : "";
        judgeHtml = `${range[0]}–${range[1]}° ` + (jv ? `<span class="badge ${cls}">${escapeHtml(statusText(jv))}</span>` : "");
      }
    }
    html += `<tr>${i === 0 ? `<td rowspan="${METRIC_KEYS.length}"><b>${s.nValid}</b> / ${s.nCycles} 圈</td>` : ""}
      <td>${METRICS[k].label} <span class="muted">(${METRICS[k].note})</span></td>
      <td><b>${m?.max ? fmt1(m.max.median) + "°" : "—"}</b></td>
      <td>${m?.max ? fmt1(m.max.lo) + "–" + fmt1(m.max.hi) + "°" : "—"}</td>
      <td><b>${m?.min ? fmt1(m.min.median) + "°" : "—"}</b></td>
      <td>${m?.min ? fmt1(m.min.lo) + "–" + fmt1(m.min.hi) + "°" : "—"}</td>
      <td>${judgeHtml}</td></tr>`;
  });
  html += `</tbody>`;
  t.innerHTML = html;
}

// ---------- 可视化 Range Gauge Bar ----------
function buildRangeGaugeHTML(value, range, status) {
  if (value == null || !isFinite(value) || !range) return "";
  const [lo, hi] = range;
  const span = Math.max(4, hi - lo);
  const margin = Math.max(2, span * 0.25);
  const minScale = Math.min(lo - span * 0.85, value - 4);
  const maxScale = Math.max(hi + span * 0.85, value + 4);
  const total = Math.max(1, maxScale - minScale);
  const pct = (x) => clamp(((x - minScale) / total) * 100, 0, 100);

  const zLeft = pct(lo), zWidth = Math.max(4, pct(hi) - zLeft);
  const nLeft = pct(lo - margin), nWidth = Math.max(6, pct(hi + margin) - nLeft);
  const needleLeft = clamp(pct(value), 3, 97);
  const cls = status === "out" ? "bad" : (status || "ok");

  return `<div class="gauge-wrap">
    <div class="gauge-track">
      <div class="gauge-near" style="left:${nLeft.toFixed(1)}%;width:${nWidth.toFixed(1)}%"></div>
      <div class="gauge-zone" style="left:${zLeft.toFixed(1)}%;width:${zWidth.toFixed(1)}%"></div>
      <div class="gauge-needle ${cls}" style="left:${needleLeft.toFixed(1)}%"></div>
    </div>
    <div class="gauge-ticks">
      <span>${Math.floor(minScale)}°</span>
      <span class="gt-target">目标 ${lo}–${hi}°</span>
      <span>${Math.ceil(maxScale)}°</span>
    </div>
  </div>`;
}

// ---------- 结论与建议仪表盘 ----------
function renderFindings() {
  const box = $("findList");
  if (!S.analysis) { box.innerHTML = ""; return; }
  box.innerHTML = "";
  const st = S.analysis.settings || { discipline: "road", style: "neutral" };
  const findings = S.analysis.findings;
  const overall = findings.find((f) => f.id === "overall");
  const metricCards = findings.filter((f) => !!f.metric);
  const others = findings.filter((f) => f.id !== "overall" && !f.metric);

  // 1) Executive Fit Score Hero
  if (overall) {
    const total = metricCards.length;
    const okN = metricCards.filter((x) => x.level === "ok").length;
    const nearN = metricCards.filter((x) => x.level === "near").length;
    const score = total ? Math.round(((okN + nearN * 0.5) / total) * 100) : 0;
    const r = 36, circ = 2 * Math.PI * r;
    const offset = circ * (1 - score / 100);
    const ringCol = overall.level === "ok" ? COLORS.ok : overall.level === "near" ? COLORS.near : COLORS.bad;
    const firstFix = metricCards.find((x) => x.level === "bad") || metricCards.find((x) => x.level === "near");

    const hero = document.createElement("div");
    hero.className = `overall-hero ${overall.level || "info"}`;
    hero.innerHTML = `
      <div class="score-ring-box">
        <svg viewBox="0 0 88 88">
          <circle class="score-ring-bg" cx="44" cy="44" r="${r}"/>
          <circle class="score-ring-fg" cx="44" cy="44" r="${r}" stroke="${ringCol}"
            stroke-dasharray="${circ.toFixed(2)}" stroke-dashoffset="${circ.toFixed(2)}"/>
        </svg>
        <div class="score-ring-center">
          <span class="score-ring-num">${score}%</span>
          <span class="score-ring-sub">${okN}/${total} 达标</span>
        </div>
      </div>
      <div class="overall-body">
        <div class="overall-top">
          <h4>${escapeHtml(overall.title)}</h4>
          <span class="preset-pill">${escapeHtml(disciplineLabel(st.discipline))} · ${escapeHtml(styleLabel(st.discipline, st.style))}</span>
        </div>
        <p class="overall-desc">${escapeHtml(overall.text)}</p>
        ${firstFix?.advice ? `<div class="priority-box"><span class="priority-tag">优先微调</span><span><b>${escapeHtml(METRICS[firstFix.metric]?.label || "")}：</b>${escapeHtml(firstFix.advice)}</span></div>` : ""}
      </div>`;
    if (overall.frameIdx != null) {
      hero.onclick = () => {
        if (firstFix?.metric) selectMetric(firstFix.metric);
        goFrame(overall.frameIdx);
        flashStage();
      };
    }
    box.appendChild(hero);
    requestAnimationFrame(() => {
      const fg = hero.querySelector(".score-ring-fg");
      if (fg) fg.style.strokeDashoffset = offset.toFixed(2);
    });
  }

  // 2) 2×2 Metric Gauge Cards Grid
  if (metricCards.length) {
    const grid = document.createElement("div");
    grid.className = "metrics-grid";
    metricCards.forEach((f, idx) => {
      const jd = JUDGED.find((j) => j.key === f.metric);
      const val = jd ? S.analysis.summary.metrics[f.metric]?.[jd.pick]?.median : null;
      const range = getRange(st.discipline, st.style, f.metric);
      const jv = judgeValue(val, range);
      const el = document.createElement("div");
      el.className = `metric-card ${f.level || "info"}`;
      el.style.animationDelay = `${idx * 45}ms`;
      const badge = f.statusText ? `<span class="badge ${f.level}">${escapeHtml(f.statusText)}</span>` : "";
      el.innerHTML = `
        <div class="mc-head">
          <span class="mc-title">${escapeHtml(f.title)}</span>
          ${badge}
        </div>
        <div class="mc-value-row">
          <span class="mc-val">${escapeHtml(f.valueText)}</span>
          <span class="mc-range">${range ? `参考 ${range[0]}–${range[1]}°` : "无参考"}</span>
        </div>
        ${buildRangeGaugeHTML(val, range, jv?.status)}
        ${f.advice ? `<div class="mc-advice ${f.level === "bad" ? "bad" : ""}">${escapeHtml(f.advice)}</div>` : ""}
        <div class="mc-foot">
          <span class="mono">${f.frameIdx != null ? `帧 #${f.frameIdx + 1} · ${S.analysis.frames[f.frameIdx].t.toFixed(2)}s` : "—"}</span>
          <span class="mc-jump">查看该帧 →</span>
        </div>
        <details><summary>依据 / 疑点 / 单变量复测方案</summary>
          ${f.evidence ? `<p class="tech"><b>依据：</b>${escapeHtml(f.evidence.replace(/^依据：/, ""))}</p>` : ""}
          ${f.doubt ? `<p class="tech"><b>疑点：</b>${escapeHtml(f.doubt.replace(/^疑点：/, ""))}</p>` : ""}
          ${f.retest ? `<p class="tech"><b>复测：</b>${escapeHtml(f.retest)}</p>` : ""}
        </details>`;
      if (f.frameIdx != null) {
        el.onclick = (e) => {
          if (e.target.closest("details")) return;
          selectMetric(f.metric);
          goFrame(f.frameIdx);
          flashStage();
        };
      }
      grid.appendChild(el);
    });
    box.appendChild(grid);
  }

  // 3) Secondary findings (repeatability, warnings, disclaimer)
  for (const f of others) {
    const el = document.createElement("div");
    const isDisc = f.id === "disclaimer";
    el.className = `find ${isDisc ? "disclaimer" : (f.level || "info")} ${f.frameIdx != null ? "clickable" : ""}`;
    el.innerHTML = `
      <h4>${escapeHtml(f.title)}</h4>
      ${f.text ? `<p>${escapeHtml(f.text)}</p>` : ""}
      ${f.evidence ? `<p><b>依据：</b>${escapeHtml(f.evidence.replace(/^依据：/, ""))}</p>` : ""}
      ${f.doubt && f.doubt !== "疑点：—" ? `<p><b>疑点：</b>${escapeHtml(f.doubt.replace(/^疑点：/, ""))}</p>` : ""}
      ${f.retest ? `<p><b>建议：</b>${escapeHtml(f.retest)}</p>` : ""}`;
    if (f.frameIdx != null) el.onclick = () => { goFrame(f.frameIdx); flashStage(); };
    box.appendChild(el);
  }
}

// ---------- 指标选项卡 + 遥测曲线 ----------
function buildMetricTabs() {
  $("selMetric").innerHTML = METRIC_KEYS.map((k) => `<option value="${k}">${METRICS[k].label}（${METRICS[k].note}）</option>`).join("");
  const tabs = $("metricTabs");
  if (!tabs) return;
  tabs.innerHTML = METRIC_KEYS.map((k) =>
    `<button type="button" class="metric-tab${k === "kneeInterior" ? " active" : ""}" data-mk="${k}">${METRICS[k].label}</button>`
  ).join("");
  tabs.querySelectorAll(".metric-tab").forEach((btn) => {
    btn.onclick = () => selectMetric(btn.dataset.mk);
  });
}
function selectMetric(mk) {
  if (!METRICS[mk]) return;
  $("selMetric").value = mk;
  const tabs = $("metricTabs");
  if (tabs) tabs.querySelectorAll(".metric-tab").forEach((b) => b.classList.toggle("active", b.dataset.mk === mk));
  drawChart();
}
buildMetricTabs();
$("selMetric").value = "kneeInterior";
$("selMetric").onchange = () => selectMetric($("selMetric").value);

function drawChart() {
  const c = $("chart");
  const box = c.parentElement;
  const w = Math.max(240, box.clientWidth), h = 220;
  const dpr = window.devicePixelRatio || 1;
  c.width = Math.round(w * dpr);
  c.height = Math.round(h * dpr);
  c.style.height = h + "px";
  const ctx = c.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  // Dark canvas backdrop
  ctx.fillStyle = "rgba(255, 255, 255, 0.9)";
  ctx.beginPath(); ctx.roundRect(0, 0, w, h, 10); ctx.fill();
  ctx.strokeStyle = "rgba(100, 109, 122, 0.14)";
  ctx.lineWidth = 1;
  ctx.stroke();

  if (!S.analysis || !S.frames.length) return;
  const mk = $("selMetric").value;
  const data = S.analysis.data;
  const n = data.length;
  const PAD = { l: 48, r: 16, t: 20, b: 26 };
  const cw = w - PAD.l - PAD.r, ch = h - PAD.t - PAD.b;
  const vals = data.map((d) => d.m[mk]).filter((v) => v != null);
  if (!vals.length) {
    ctx.fillStyle = "#646d7a";
    ctx.font = "13px sans-serif";
    ctx.fillText("暂无此指标数据，请先运行骨架识别或手动标点。", 24, h / 2);
    return;
  }

  const curSt = S.analysis.settings || { discipline: "road", style: "neutral" };
  const bandRange = getRange(curSt.discipline, curSt.style, mk);
  let lo = Math.min(...vals), hi = Math.max(...vals);
  if (bandRange) {
    lo = Math.min(lo, bandRange[0] - 2);
    hi = Math.max(hi, bandRange[1] + 2);
  }
  if (hi - lo < 2) { hi += 1; lo -= 1; }
  const padV = (hi - lo) * 0.12;
  lo -= padV; hi += padV;

  const t0 = data[0].t, t1 = data[n - 1].t;
  const X = (i) => PAD.l + (t1 > t0 ? ((data[i].t - t0) / (t1 - t0)) * cw : (i / Math.max(1, n - 1)) * cw);
  const Y = (v) => PAD.t + (1 - (v - lo) / (hi - lo)) * ch;

  // Gridlines + Y-axis labels
  ctx.strokeStyle = "rgba(100, 109, 122, 0.1)";
  ctx.lineWidth = 1;
  ctx.fillStyle = "#646d7a";
  ctx.font = '10.5px "Cascadia Mono", Consolas, monospace';
  for (let k = 0; k <= 4; k++) {
    const v = lo + ((hi - lo) * k) / 4;
    const y = Y(v);
    ctx.beginPath(); ctx.moveTo(PAD.l, y); ctx.lineTo(w - PAD.r, y); ctx.stroke();
    ctx.textAlign = "right";
    ctx.fillText(v.toFixed(0) + "°", PAD.l - 7, y + 3.5);
  }
  ctx.textAlign = "left";

  // Target emerald band
  if (bandRange) {
    const yTop = Y(Math.min(hi, bandRange[1]));
    const yBot = Y(Math.max(lo, bandRange[0]));
    if (yBot > yTop) {
      ctx.fillStyle = "rgba(14, 159, 110, 0.12)";
      ctx.fillRect(PAD.l, yTop, cw, yBot - yTop);
      ctx.strokeStyle = "rgba(14, 159, 110, 0.45)";
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.moveTo(PAD.l, yTop); ctx.lineTo(w - PAD.r, yTop);
      ctx.moveTo(PAD.l, yBot); ctx.lineTo(w - PAD.r, yBot);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = COLORS.ok;
      ctx.font = '600 10.5px "Cascadia Mono", Consolas, monospace';
      ctx.fillText(`参考 ${bandRange[0]}–${bandRange[1]}°`, PAD.l + 8, Math.max(PAD.t + 12, yTop + 13));
    }
  }

  // Cycle divider lines
  const cs = S.analysis.cyclesRes.cycles || [];
  cs.forEach((cy, i) => {
    const x = X(cy.startIdx);
    ctx.save();
    ctx.strokeStyle = "rgba(100, 109, 122, 0.25)";
    ctx.setLineDash([3, 3]);
    ctx.beginPath(); ctx.moveTo(x, PAD.t); ctx.lineTo(x, PAD.t + ch); ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = cy.valid ? "#0e9f6e" : "#b67600";
    ctx.font = '700 10px "Cascadia Mono", Consolas, monospace';
    ctx.fillText(`C${i + 1}`, x + 3, PAD.t - 5);
    ctx.restore();
  });

  // Subtle vertical area gradient under curve
  ctx.save();
  const grad = ctx.createLinearGradient(0, PAD.t, 0, PAD.t + ch);
  grad.addColorStop(0, "rgba(244, 77, 25, 0.24)");
  grad.addColorStop(1, "rgba(244, 77, 25, 0.0)");
  let started = false, lastX = PAD.l;
  ctx.beginPath();
  for (let i = 0; i < n; i++) {
    const v = data[i].m[mk];
    if (v == null) continue;
    const xi = X(i), yi = Y(v);
    if (!started) { ctx.moveTo(xi, PAD.t + ch); ctx.lineTo(xi, yi); started = true; }
    else { ctx.lineTo(xi, yi); }
    lastX = xi;
  }
  if (started) {
    ctx.lineTo(lastX, PAD.t + ch);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();
  }
  ctx.restore();

  // Telemetry polyline: clean cyan, interpolated amber
  let prev = null;
  for (let i = 0; i < n; i++) {
    const v = data[i].m[mk];
    if (v == null) { prev = null; continue; }
    if (prev != null && prev.v != null) {
      const clean = data[i].cleanMetric[mk] && data[prev.i].cleanMetric[mk];
      ctx.strokeStyle = clean ? COLORS.accent : COLORS.near;
      ctx.lineWidth = 2.1;
      ctx.beginPath(); ctx.moveTo(X(prev.i), Y(prev.v)); ctx.lineTo(X(i), Y(v)); ctx.stroke();
    }
    prev = { i, v };
  }

  // Extrema markers on valid cycles
  const jd = JUDGED.find((j) => j.key === mk);
  if (jd) {
    for (const cy of cs) {
      if (!cy.valid) continue;
      const ex = cy.extremes[mk];
      const eIdx = jd.pick === "max" ? ex.maxIdx : ex.minIdx;
      const eVal = jd.pick === "max" ? ex.max : ex.min;
      if (eIdx == null || eVal == null) continue;
      ctx.beginPath();
      ctx.arc(X(eIdx), Y(eVal), 3.3, 0, Math.PI * 2);
      ctx.fillStyle = COLORS.ok;
      ctx.fill();
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 1.2;
      ctx.stroke();
    }
  }

  // Hover crosshair
  if (S.chartHoverIdx != null && S.chartHoverIdx >= 0 && S.chartHoverIdx < n) {
    const hx = X(S.chartHoverIdx);
    ctx.strokeStyle = "rgba(15, 23, 42, 0.3)";
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(hx, PAD.t); ctx.lineTo(hx, PAD.t + ch); ctx.stroke();
    const hv = data[S.chartHoverIdx].m[mk];
    if (hv != null) {
      ctx.fillStyle = COLORS.accent;
      ctx.beginPath(); ctx.arc(hx, Y(hv), 3.5, 0, Math.PI * 2); ctx.fill();
    }
  }

  // Playhead laser line
  if (S.cur >= 0 && S.cur < n) {
    const cx = X(S.cur);
    ctx.strokeStyle = COLORS.bad;
    ctx.lineWidth = 1.6;
    ctx.beginPath(); ctx.moveTo(cx, PAD.t); ctx.lineTo(cx, PAD.t + ch); ctx.stroke();
    const v = data[S.cur].m[mk];
    if (v != null) {
      ctx.fillStyle = "rgba(220, 59, 82, 0.3)";
      ctx.beginPath(); ctx.arc(cx, Y(v), 7.5, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = COLORS.bad;
      ctx.beginPath(); ctx.arc(cx, Y(v), 4, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = "#fff";
      ctx.lineWidth = 1.2;
      ctx.stroke();
    }
  }

  // X-axis time ticks
  ctx.fillStyle = "#646d7a";
  ctx.font = '10.5px "Cascadia Mono", Consolas, monospace';
  ctx.textAlign = "center";
  for (let k = 0; k <= 4; k++) {
    const tt = t0 + ((t1 - t0) * k) / 4;
    const x = PAD.l + (k / 4) * cw;
    ctx.fillText(tt.toFixed(1) + "s", x, h - 8);
  }
  ctx.textAlign = "left";
  S.chartGeom = { PAD, cw, ch, t0, t1, n, w, h };
}

function chartEventToIdx(e) {
  if (!S.chartGeom || !S.frames.length) return null;
  const rect = $("chart").getBoundingClientRect();
  const { PAD, cw, t0, t1 } = S.chartGeom;
  const frac = clamp((e.clientX - rect.left - PAD.l) / cw, 0, 1);
  const t = t0 + (t1 - t0) * frac;
  let best = 0, bd = Infinity;
  S.frames.forEach((f, i) => { const dd = Math.abs(f.t - t); if (dd < bd) { bd = dd; best = i; } });
  return best;
}

const chartEl = $("chart");
const chartTip = $("chartTooltip");
chartEl.addEventListener("mousedown", (e) => {
  const idx = chartEventToIdx(e);
  if (idx == null) return;
  S.chartDragging = true;
  goFrame(idx);
});
chartEl.addEventListener("mousemove", (e) => {
  const idx = chartEventToIdx(e);
  if (idx == null || !S.analysis) return;
  S.chartHoverIdx = idx;
  if (S.chartDragging) goFrame(idx);
  drawChart();
  const rect = chartEl.getBoundingClientRect();
  const mk = $("selMetric").value;
  const v = S.analysis.data[idx]?.m?.[mk];
  const t = S.frames[idx]?.t ?? 0;
  const cs = S.analysis.cyclesRes.cycles || [];
  let cyc = "";
  for (let i = 0; i < cs.length; i++) if (idx >= cs[i].startIdx && idx <= cs[i].endIdx) { cyc = ` · C${i + 1}`; break; }
  chartTip.textContent = `#${idx + 1} · ${t.toFixed(2)}s · ${v != null ? v.toFixed(1) + "°" : "—"}${cyc}`;
  chartTip.style.left = `${clamp(e.clientX - rect.left, 72, rect.width - 72)}px`;
  chartTip.style.top = `${clamp(e.clientY - rect.top - 10, 28, rect.height - 20)}px`;
  chartTip.hidden = false;
});
chartEl.addEventListener("mouseleave", () => {
  S.chartHoverIdx = null;
  if (chartTip) chartTip.hidden = true;
  drawChart();
});
window.addEventListener("mouseup", () => { S.chartDragging = false; });

// ---------- 帧跳转 / 播放 ----------
let seekSeq = 0;
async function goFrame(i) {
  if (S.scanning) return;
  if (!S.frames.length) return;
  S.cur = clamp(i, 0, S.frames.length - 1);
  const t = S.frames[S.cur].t;
  const seq = ++seekSeq;
  if (Math.abs(video.currentTime - t) > 0.0005) {
    await new Promise((res) => {
      const done = () => { video.removeEventListener("seeked", done); res(); };
      video.addEventListener("seeked", done);
      video.currentTime = t;
      setTimeout(res, 400);
    });
  }
  if (seq !== seekSeq) return;
  updateFrameInfo();
  updateStageHud();
  drawOverlay();
  drawTimeline();
  renderPtList();
  drawChart();
}
video.addEventListener("seeked", () => { drawOverlay(); });

$("btnPrev").onclick = () => goFrame(S.cur - 1);
$("btnNext").onclick = () => goFrame(S.cur + 1);
$("chkSkel").onchange = () => drawOverlay();
if ($("chkAngles")) $("chkAngles").onchange = () => drawOverlay();
if ($("chkTrail")) $("chkTrail").onchange = () => drawOverlay();

function onPlayFrame(now, meta) {
  if (!S.playing) return;
  const t = meta.mediaTime;
  let lo = 0, hi = S.frames.length - 1;
  while (lo < hi) { const m = (lo + hi) >> 1; if (S.frames[m].t < t) lo = m + 1; else hi = m; }
  let idx = lo;
  if (idx > 0 && Math.abs(S.frames[idx - 1].t - t) < Math.abs(S.frames[idx].t - t)) idx--;
  if (idx !== S.cur) {
    S.cur = idx;
    updateFrameInfo();
    updateStageHud();
    drawOverlay();
    drawTimeline();
    renderPtList();
    drawChart();
  }
  const clipEnd = S.rec?.meta?.clipEnd;
  if (clipEnd != null && t >= clipEnd - 1e-3) {
    video.pause();
    S.playing = false;
    $("btnPlay").textContent = "▶ 播放";
    return;
  }
  if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(onPlayFrame);
}

function togglePlay() {
  if (S.scanning) return;
  if (!S.frames.length) return;
  if (S.playing) {
    video.pause();
    S.playing = false;
    $("btnPlay").textContent = "▶ 播放";
    return;
  }
  if (S.cur >= S.frames.length - 1) goFrame(0);
  video.playbackRate = Number($("selSpeed").value) || 1;
  S.playing = true;
  $("btnPlay").textContent = "⏸ 暂停";
  video.play();
  if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(onPlayFrame);
}
$("btnPlay").onclick = togglePlay;
$("selSpeed").onchange = () => {
  video.playbackRate = Number($("selSpeed").value) || 1;
  syncSegGroup("speedSwitch", $("selSpeed").value);
};
bindSegGroup("speedSwitch", (val) => {
  $("selSpeed").value = val;
  video.playbackRate = Number(val) || 1;
});

// ---------- 画面交互：拖点 + 2.6× 光学放大镜 / 五通标定 ----------
function evToCanvasInfo(e) {
  const R = videoContentRect();
  const wrap = $("videoWrap").getBoundingClientRect();
  const px = e.clientX - wrap.left;
  const py = e.clientY - wrap.top;
  const norm = { x: (px - R.x) / R.w, y: (py - R.y) / R.h };
  const inside = px >= R.x && px <= R.x + R.w && py >= R.y && py <= R.y + R.h;
  return { px, py, norm, R, inside };
}

function findHitPoint(px, py, R) {
  const pts = curPts();
  let best = null, bd = 18;
  for (const k of POINT_KEYS) {
    const p = pts[k];
    if (!p || !p.valid) continue;
    const d = Math.hypot(px - (R.x + p.x * R.w), py - (R.y + p.y * R.h));
    if (d < bd) { bd = d; best = k; }
  }
  return best;
}

overlay.addEventListener("mousedown", (e) => {
  if (!S.rec || !S.frames.length) return;
  const { px, py, norm, R } = evToCanvasInfo(e);
  S.pointerPx = { x: px, y: py };
  S.pointerNorm = norm;

  if (S.picking) {
    S.rec.meta.bb = { x: round(clamp(norm.x, 0, 1), 5), y: round(clamp(norm.y, 0, 1), 5) };
    S.picking = false;
    $("pickHint").hidden = true;
    overlay.style.cursor = "";
    updateBBStatusUI();
    saveMeta();
    reanalyze();
    showToast("五通中心已标定，周期与角度结论已更新", "ok");
    return;
  }

  const best = findHitPoint(px, py, R);
  if (!best) return;
  S.selPt = best;
  renderPtList();
  const g = S.frames[S.cur].g;
  const before = S.rec.pts[g]?.[best] ? { ...S.rec.pts[g][best] } : null;
  S.drag = { k: best, g, before };
  overlay.style.cursor = "grabbing";
  drawOverlay();
  e.preventDefault();
});

overlay.addEventListener("mousemove", (e) => {
  if (!S.rec || !S.frames.length) return;
  const { px, py, norm, R, inside } = evToCanvasInfo(e);
  S.pointerPx = { x: px, y: py };
  S.pointerNorm = norm;
  S.pointerInVideo = inside;

  if (S.picking) {
    overlay.style.cursor = "crosshair";
    drawOverlay();
    return;
  }
  if (!S.drag) {
    const hit = findHitPoint(px, py, R);
    if (hit !== S.hoverPt) {
      S.hoverPt = hit;
      overlay.style.cursor = hit ? "grab" : "";
      drawOverlay();
    }
  }
});

overlay.addEventListener("mouseleave", () => {
  S.pointerInVideo = false;
  if (!S.drag) {
    S.hoverPt = null;
    drawOverlay();
  }
});

window.addEventListener("mousemove", (e) => {
  if (!S.drag) return;
  const { px, py, norm } = evToCanvasInfo(e);
  S.pointerPx = { x: px, y: py };
  S.pointerNorm = norm;
  if (!S.rec.pts[S.drag.g]) S.rec.pts[S.drag.g] = {};
  S.rec.pts[S.drag.g][S.drag.k] = {
    x: round(clamp(norm.x, 0, 1), 5),
    y: round(clamp(norm.y, 0, 1), 5),
    valid: true,
    source: "manual",
    conf: 1,
  };
  if (S.analysis && S.analysis.frames[S.cur]) {
    S.analysis.frames[S.cur].pts[S.drag.k] = { ...S.rec.pts[S.drag.g][S.drag.k] };
  }
  drawOverlay();
});

window.addEventListener("mouseup", () => {
  if (!S.drag) return;
  const d = S.drag;
  S.drag = null;
  overlay.style.cursor = "";
  S.undo.push({ g: d.g, k: d.k, before: d.before });
  if (S.undo.length > 200) S.undo.shift();
  updateUndoBadge();
  saveLandmarks();
  reanalyze();
});

function undo() {
  const e = S.undo.pop();
  if (!e) return;
  if (e.before) S.rec.pts[e.g][e.k] = e.before;
  else if (S.rec.pts[e.g]) delete S.rec.pts[e.g][e.k];
  updateUndoBadge();
  saveLandmarks();
  reanalyze();
  showToast(`已撤销 ${POINT_LABELS[e.k] || ""} 的调整`, "info", 1800);
}
$("btnUndo").onclick = undo;

window.addEventListener("keydown", (e) => {
  if ($("view-record").hidden) return;
  if (e.target.tagName === "INPUT" || e.target.tagName === "SELECT" || e.target.tagName === "TEXTAREA") return;
  if (e.key === "Escape" && S.tourIdx >= 0) { closeTour(true); return; }
  if (e.key === "Escape" && S.picking) {
    S.picking = false;
    $("pickHint").hidden = true;
    overlay.style.cursor = "";
    drawOverlay();
    return;
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { e.preventDefault(); undo(); return; }
  if (e.key === "ArrowLeft") { e.preventDefault(); goFrame(S.cur - 1); }
  else if (e.key === "ArrowRight") { e.preventDefault(); goFrame(S.cur + 1); }
  else if (e.key === " ") { e.preventDefault(); togglePlay(); }
  else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
    if (!S.rec || !S.frames.length) return;
    e.preventDefault();
    const k = S.selPt, g = S.frames[S.cur].g;
    const p = curPts()[k];
    if (!p || !p.valid) return;
    const before = S.rec.pts[g]?.[k] ? { ...S.rec.pts[g][k] } : null;
    const dy = e.key === "ArrowUp" ? -0.002 : 0.002;
    if (!S.rec.pts[g]) S.rec.pts[g] = {};
    S.rec.pts[g][k] = { x: before ? before.x : p.x, y: clamp((before ? before.y : p.y) + dy, 0, 1), valid: true, source: "manual", conf: 1 };
    S.undo.push({ g, k, before });
    updateUndoBadge();
    saveLandmarks();
    reanalyze();
  }
});

// ---------- 五通标定 ----------
function startPickBB() {
  if (!S.frames.length) return;
  if (S.tourIdx >= 0) closeTour(true);
  S.picking = true;
  $("pickHint").hidden = false;
  if ($("pickHintText")) $("pickHintText").textContent = "请在画面上点击五通（牙盘中心）位置";
  overlay.style.cursor = "crosshair";
  drawOverlay();
}
$("btnPickBB").onclick = () => {
  if (!S.frames.length) {
    showToast(S.scanning ? "正在扫描帧时间戳，请稍候" : "还没有可用帧数据", "warn");
    return;
  }
  if (S.picking) {
    S.picking = false;
    $("pickHint").hidden = true;
    overlay.style.cursor = "";
    drawOverlay();
    return;
  }
  startPickBB();
};

// ---------- 设置保存与双向控件绑定 ----------
async function saveMeta() {
  if (!S.rec) return;
  try {
    await fetch(`/api/records/${S.rec.id}/meta`, {
      method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(S.rec.meta),
    });
  } catch (e) { console.error(e); }
}

let lmTimer = null;
function saveLandmarks() {
  if (!S.rec) return;
  clearTimeout(lmTimer);
  lmTimer = setTimeout(() => {
    fetch(`/api/records/${S.rec.id}/landmarks`, {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ frameTimes: S.rec.frameTimes, raw: S.rec.raw, pts: S.rec.pts }),
    }).catch(console.error);
  }, 250);
}

$("inpRecName").onchange = () => {
  if (!S.rec) return;
  S.rec.meta.name = $("inpRecName").value || "未命名记录";
  $("curName").textContent = S.rec.meta.name;
  saveMeta();
};

function updateStyleNote() {
  const d = $("selDiscipline").value, st = $("selStyle").value;
  const disc = DISCIPLINES[d] || DISCIPLINES.road;
  const sty = disc.styles[st] || disc.styles.neutral;
  $("styleNote").textContent = sty.note || "";
}

function applyDiscipline(val) {
  $("selDiscipline").value = val;
  syncSegGroup("discSwitch", val);
  if (S.rec) { S.rec.meta.discipline = val; saveMeta(); }
  updateStyleNote();
  updateTopbarPreset();
  reanalyze();
}
function applyStyle(val) {
  $("selStyle").value = val;
  syncSegGroup("styleSwitch", val);
  if (S.rec) { S.rec.meta.style = val; saveMeta(); }
  updateStyleNote();
  updateTopbarPreset();
  reanalyze();
}
$("selDiscipline").onchange = () => applyDiscipline($("selDiscipline").value);
$("selStyle").onchange = () => applyStyle($("selStyle").value);
bindSegGroup("discSwitch", applyDiscipline);
bindSegGroup("styleSwitch", applyStyle);

bindSegGroup("modelSwitch", (val) => { $("selModel").value = val; updateWorkbenchBadges(); });
$("selModel").onchange = () => { syncSegGroup("modelSwitch", $("selModel").value); updateWorkbenchBadges(); };

// 手机/平板默认用轻量模型（5.7MB，加载快很多）；用户仍可自己在「选择识别模型」里切回 full / heavy
if (IS_MOBILE_DEVICE) {
  $("selModel").value = "lite";
  syncSegGroup("modelSwitch", "lite");
  updateWorkbenchBadges();
}

for (const [id, key] of [["inpDistance", "raceDistance"], ["inpPower", "power"], ["inpCadence", "cadence"], ["inpFeeling", "feeling"], ["inpSetup", "bikeConfig"]]) {
  $(id).onchange = () => {
    if (!S.rec) return;
    S.rec.meta.setup = S.rec.meta.setup || {};
    S.rec.meta.setup[key] = $(id).value;
    saveMeta();
    updateWorkbenchBadges();
  };
}

// ---------- Frame Geo 车设导入 ----------
async function importFrameGeoFile(file) {
  if (!S.rec) return;
  $("fgStatus").textContent = "正在解析工程文件…";
  try {
    const data = JSON.parse(await file.text());
    const fg = parseFrameGeo(data);
    S.rec.meta.frameGeo = fg;
    saveMeta();
    renderFrameGeo();
    $("fgStatus").textContent = `已导入：${file.name}`;
    showToast(`已导入车设：${fg.modelName || file.name}`, "ok");
  } catch (e) {
    $("fgStatus").textContent = "导入失败：" + (e?.message || e);
    showToast("Frame Geo 导入失败", "warn");
  }
}

function renderFrameGeo() {
  const fg = S.rec?.meta?.frameGeo;
  const box = $("fgBox");
  box.innerHTML = "";
  $("btnFgClear").hidden = !fg;
  if (!fg) return;
  for (const [k, v] of frameGeoLines(fg)) {
    const d = document.createElement("div");
    d.className = "fg-row";
    d.innerHTML = `<span class="k">${escapeHtml(k)}</span><span class="v">${escapeHtml(v)}</span>`;
    box.appendChild(d);
  }
}
$("btnFgImport").onclick = () => $("fgFile").click();
$("fgFile").onchange = () => { const f = $("fgFile").files[0]; $("fgFile").value = ""; if (f) importFrameGeoFile(f); };
const fgCard = $("fgCard");
for (const ev of ["dragenter", "dragover"]) fgCard.addEventListener(ev, (e) => { e.preventDefault(); fgCard.classList.add("over"); });
fgCard.addEventListener("dragleave", () => fgCard.classList.remove("over"));
fgCard.addEventListener("drop", (e) => {
  e.preventDefault(); fgCard.classList.remove("over");
  const f = e.dataTransfer?.files?.[0];
  if (f && /\.json$/i.test(f.name)) importFrameGeoFile(f);
});
$("btnFgClear").onclick = () => {
  if (!S.rec) return;
  delete S.rec.meta.frameGeo;
  saveMeta();
  renderFrameGeo();
  $("fgStatus").textContent = "已清除车设信息";
  showToast("已清除车设参数", "info");
};

// ---------- 近侧腿切换 ----------
function mapFromRaw(raw, side) {
  const map = SIDE_MAP[side];
  if (!map) return {};
  const out = {};
  const get = (idx) => {
    const p = raw[idx];
    if (!p) return null;
    const [x, y, vis] = p;
    if (!(vis >= 0.3) || x < -0.02 || x > 1.02 || y < -0.02 || y > 1.02) return null;
    return { x, y, valid: true, source: "auto", conf: vis };
  };
  for (const k of POINT_KEYS) {
    if (k === "pedal") continue;
    const p = get(map[k]);
    if (p) out[k] = p;
  }
  if (out.ball) out.pedal = { ...out.ball, conf: Math.min(0.9, out.ball.conf * 0.8) };
  return out;
}

function remapSide(side) {
  const gs = Object.keys(S.rec.raw);
  if (!gs.length) return;
  for (const g of gs) {
    const fresh = mapFromRaw(S.rec.raw[g], side);
    const cur = S.rec.pts[g] || {};
    const out = {};
    for (const k of POINT_KEYS) {
      if (cur[k] && cur[k].source === "manual") out[k] = cur[k];
      else if (fresh[k]) out[k] = fresh[k];
    }
    S.rec.pts[g] = out;
  }
  saveLandmarks();
  reanalyze();
}

function applyLeg(val) {
  $("selLeg").value = val;
  syncSegGroup("legSwitch", val);
  if (!S.rec) return;
  S.rec.meta.nearLeg = val;
  saveMeta();
  if (val) remapSide(val);
}
$("selLeg").onchange = () => applyLeg($("selLeg").value);
bindSegGroup("legSwitch", applyLeg);

function guessSide() {
  let L = 0, R = 0, n = 0;
  for (const g of Object.keys(S.rec.raw)) {
    const raw = S.rec.raw[g];
    n++;
    for (const i of [11, 13, 15, 23, 25, 27, 29, 31]) L += raw[i]?.[2] ?? 0;
    for (const i of [12, 14, 16, 24, 26, 28, 30, 32]) R += raw[i]?.[2] ?? 0;
  }
  if (!n) return null;
  return L >= R ? "left" : "right";
}

// ---------- MediaPipe 自动识别 ----------
async function getLandmarker(modelName) {
  if (S.landmarker && S.landmarkerModel === modelName) return S.landmarker;
  try { S.landmarker?.close?.(); } catch {}
  S.landmarker = null;
  const setLoadStatus = (t, pct = 4) => {
    const el = $("detectStatus");
    if (el) el.textContent = t;
    setPipelineBanner(true, "第 2/2 步 · MediaPipe 骨架追踪", t, pct);
  };

  // 资源根：在线版优先国内镜像（jsDelivr），不通再回原站
  const assetBase = await getAssetBase();

  // 1) 自己下载模型：能看到进度；某个源失败/超时会自动换下一个
  const rel = `models/pose_landmarker_${modelName}.task`;
  const onModelProgress = (got, total, url) => {
    const mb = (got / 1048576).toFixed(1);
    const fromMirror = !url.startsWith(BASE) ? "（国内镜像）" : "";
    // 网页是 gzip 压缩传输的，Content-Length 是压缩后大小；解压后的字节数可能超过它，这时只报已下载量
    const showTotal = total && got <= total * 1.02;
    setLoadStatus(
      showTotal
        ? `正在下载识别模型${fromMirror} ${mb} / ${(total / 1048576).toFixed(1)} MB…`
        : `正在下载识别模型${fromMirror} ${mb} MB…`,
      showTotal ? Math.min(100, (got / total) * 100) : 4
    );
  };
  setLoadStatus(`正在下载识别模型（${modelName}）…`);
  let modelBuf = null;
  try {
    if (modelName === "heavy" && ASSET_MIRRORS.length) {
      // heavy 30MB 超过 jsDelivr 20MB 单文件限制：镜像上放的是拆成两片的 .part1/.part2，下完拼起来
      try {
        let done = 0;
        const parts = [];
        for (const sfx of [".part1", ".part2"]) {
          const purls = ASSET_MIRRORS.map((b) => b + rel + sfx);
          const buf = await fetchBytesWithFallback(purls, (got, total, url) => onModelProgress(done + got, 0, url));
          parts.push(buf);
          done += buf.length;
        }
        modelBuf = new Uint8Array(done);
        let off = 0;
        for (const p of parts) { modelBuf.set(p, off); off += p.length; }
      } catch (e) {
        console.warn("heavy 镜像分片下载失败，回退原站整文件：", e);
        modelBuf = null;
      }
    }
    if (!modelBuf) {
      const urls = Array.from(new Set([
        ...(modelName === "heavy" ? [] : [assetBase, ...ASSET_MIRRORS].map((b) => b + rel)),
        BASE + rel,
      ]));
      modelBuf = await fetchBytesWithFallback(urls, onModelProgress);
    }
  } catch (e) {
    throw new Error(`识别模型下载失败（${(e && e.message) || e}），请检查网络后重试`);
  }

  // 2) 识别引擎（wasm）
  setLoadStatus("正在加载识别引擎（首次约 15MB）…");
  let vision;
  try {
    vision = await FilesetResolver.forVisionTasks(assetBase + "vendor/mediapipe/wasm");
  } catch (e) {
    if (assetBase === BASE) throw e;
    console.warn("镜像加载识别引擎失败，换本站重试：", e);
    vision = await FilesetResolver.forVisionTasks(BASE + "vendor/mediapipe/wasm");
  }
  setLoadStatus(`正在启动识别模型（${modelName}）…`);
  const opts = (delegate) => ({
    baseOptions: { modelAssetBuffer: modelBuf.slice(), delegate },
    runningMode: "IMAGE",
    numPoses: 1,
    minPoseDetectionConfidence: 0.3,
    minPosePresenceConfidence: 0.3,
    minTrackingConfidence: 0.3,
  });
  let lm;
  try { lm = await PoseLandmarker.createFromOptions(vision, opts("GPU")); }
  catch (e) { console.warn("GPU 不可用，切换 CPU：", e); lm = await PoseLandmarker.createFromOptions(vision, opts("CPU")); }
  S.landmarker = lm;
  S.landmarkerModel = modelName;
  return lm;
}

let detecting = false;
async function runDetect(opts = {}) {
  if (detecting) return;
  if (!S.rec || !S.frames.length) return;
  const myRec = S.rec;
  detecting = true;
  $("btnDetect").disabled = true;
  try {
    const modelName = opts.model || $("selModel").value;
    setPipelineBanner(true, "第 2/2 步 · MediaPipe 骨架追踪", `加载 ${modelName} 模型…`, 4);
    $("detectStatus").textContent = opts.auto ? "正在自动识别骨架…" : "正在加载识别模型…";
    const landmarker = await getLandmarker(modelName);
    const W = myRec.meta.video?.width || video.videoWidth, H = myRec.meta.video?.height || video.videoHeight;
    const cv = document.createElement("canvas");
    cv.width = W; cv.height = H;
    const cx = cv.getContext("2d");
    video.pause(); S.playing = false; $("btnPlay").textContent = "▶ 播放";
    const prog = $("detectProg"); prog.hidden = false; prog.value = 0;
    const total = S.frames.length;
    const side0 = myRec.meta.nearLeg || "";
    const t0 = performance.now();
    for (let k = 0; k < total; k++) {
      if (S.rec !== myRec) return;
      const f = S.frames[k];
      if (Math.abs(video.currentTime - f.t) > 0.0005) {
        await new Promise((res) => {
          const done = () => { video.removeEventListener("seeked", done); res(); };
          video.addEventListener("seeked", done);
          video.currentTime = f.t;
          setTimeout(res, 500);
        });
      }
      if (S.rec !== myRec) return;
      cx.drawImage(video, 0, 0, W, H);
      let res = null;
      try { res = landmarker.detect(cv); } catch { res = null; }
      const lm = res?.landmarks?.[0];
      const g = f.g;
      if (lm && lm.length >= 33) {
        const raw = lm.map((p) => [round(p.x, 5), round(p.y, 5), round(p.visibility ?? 0, 3)]);
        myRec.raw[g] = raw;
        const cur = myRec.pts[g] || {};
        const out = {};
        for (const kk of POINT_KEYS) if (cur[kk]?.source === "manual") out[kk] = cur[kk];
        const fresh = side0 ? mapFromRaw(raw, side0) : {};
        Object.assign(out, fresh, out);
        for (const kk of POINT_KEYS) if (!out[kk] && fresh[kk]) out[kk] = fresh[kk];
        myRec.pts[g] = out;
      } else if (!myRec.pts[g]) {
        myRec.pts[g] = {};
      }
      if (k % 4 === 0 || k === total - 1) {
        const pct = Math.round(((k + 1) / total) * 100);
        const el = (performance.now() - t0) / 1000;
        prog.value = pct;
        $("detectStatus").textContent = `正在识别… ${k + 1}/${total} 帧（已用 ${el.toFixed(0)}s）`;
        setPipelineBanner(true, "第 2/2 步 · MediaPipe 骨架追踪", `${k + 1}/${total} 帧 · ${pct}% · ${el.toFixed(0)}s`, pct);
        await new Promise((r) => setTimeout(r, 0));
      }
    }
    if (S.rec !== myRec) return;
    prog.value = 100;
    $("detectStatus").textContent = `识别完成，共 ${total} 帧。`;
    if (!myRec.meta.nearLeg) {
      const side = guessSide();
      if (side) {
        myRec.meta.nearLeg = side;
        $("selLeg").value = side;
        syncSegGroup("legSwitch", side);
        saveMeta();
        remapSide(side);
      }
    }
    saveLandmarks();
    reanalyze();
    drawOverlay();
    showToast(`骨架识别完成（共 ${total} 帧）`, "ok");
  } catch (e) {
    console.error(e);
    $("detectStatus").textContent = "识别失败：" + e.message;
    showToast("识别失败：" + e.message, "warn");
  } finally {
    detecting = false;
    $("btnDetect").disabled = false;
    $("detectProg").hidden = true;
    setPipelineBanner(false);
  }
}
$("btnDetect").onclick = async () => {
  await runDetect();
  if (S.rec) { await computeQuality(); if (!S.rec.meta.bb) startPickBB(); }
};

// ---------- 拍摄质量检查 ----------
async function computeQuality() {
  const box = $("qualityBox");
  if (!S.rec || !S.frames.length) { box.textContent = "还没有检测数据。"; return; }
  const items = [];
  const items2 = [];
  const meta = S.rec.meta;
  const W = meta.video?.width || video.videoWidth, H = meta.video?.height || video.videoHeight;

  const an = S.analysis;
  if (an) {
    const n = an.frames.length;
    const miss = {}, interp = {};
    for (const k of POINT_KEYS) { miss[k] = 0; interp[k] = 0; }
    for (let i = 0; i < n; i++) {
      const pts = an.frames[i].pts;
      for (const k of POINT_KEYS) {
        if (!pts[k]?.valid) miss[k]++;
        else if (pts[k].source === "interp") interp[k]++;
      }
    }
    const lowKeys = POINT_KEYS.filter((k) => miss[k] / n >= 0.15);
    if (lowKeys.length) {
      items.push({ level: "warn", text: `这些关键点在 ≥15% 的帧缺失：${lowKeys.map((k) => `${POINT_LABELS[k]}(${Math.round((miss[k] / n) * 100)}%)`).join("、")}。可能是遮挡、出画或逆光。` });
    }
    const footMissing = ["ankle", "heel", "ball"].some((k) => miss[k] / n >= 0.1);
    if (footMissing) items.push({ level: "warn", text: "脚部有 ≥10% 的帧未识别 → 建议拉远机位，确保鞋和脚踏全程入画。" });
    const edges = new Set();
    outer: for (let i = 0; i < n; i++) {
      const pts = an.frames[i].pts;
      for (const k of POINT_KEYS) {
        const p = pts[k];
        if (p?.valid && (p.x < 0.02 || p.x > 0.98 || p.y < 0.02 || p.y > 0.98)) { edges.add(POINT_LABELS[k]); if (edges.size > 4) break outer; }
      }
    }
    if (edges.size) items.push({ level: "warn", text: `关键点贴边：${[...edges].join("、")} → 可能被裁切，重拍时四周留白。` });
    if (!meta.bb) items.push({ level: "info", text: "尚未标定五通中心 → 请点击右侧「在画面上点选五通」。" });
    if (!meta.nearLeg) items.push({ level: "info", text: "近侧腿未手动锁定 → 当前为自动判断，建议复核。" });
  }

  try {
    const sampleN = 5;
    const cw = 320, ch = Math.max(1, Math.round((H / W) * cw));
    const cv = document.createElement("canvas"); cv.width = cw; cv.height = ch;
    const cx = cv.getContext("2d", { willReadFrequently: true });
    let lumSum = 0, overRatio = 0, sharpSum = 0, cnt = 0;
    const savedT = video.currentTime;
    for (let i = 0; i < sampleN; i++) {
      const t = S.frames[Math.floor((i + 0.5) * S.frames.length / sampleN)].t;
      await new Promise((res) => {
        const done = () => { video.removeEventListener("seeked", done); res(); };
        video.addEventListener("seeked", done);
        video.currentTime = t;
        setTimeout(res, 400);
      });
      cx.drawImage(video, 0, 0, cw, ch);
      const img = cx.getImageData(0, 0, cw, ch).data;
      let ls = 0, over = 0, gray = new Float32Array(cw * ch);
      for (let p = 0, q = 0; p < img.length; p += 4, q++) {
        const g = 0.299 * img[p] + 0.587 * img[p + 1] + 0.114 * img[p + 2];
        gray[q] = g; ls += g; if (g > 245) over++;
      }
      lumSum += ls / (cw * ch);
      overRatio += over / (cw * ch);
      let gr = 0, gc = 0;
      for (let y = 1; y < ch - 1; y++) for (let x = 1; x < cw - 1; x++) {
        const q = y * cw + x;
        gr += Math.abs(gray[q + 1] - gray[q - 1]);
        gc += Math.abs(gray[q + cw] - gray[q - cw]);
      }
      sharpSum += (gr + gc) / (2 * (cw - 2) * (ch - 2));
      cnt++;
    }
    await new Promise((res) => {
      const done = () => { video.removeEventListener("seeked", done); res(); };
      video.addEventListener("seeked", done);
      video.currentTime = savedT || S.frames[S.cur].t;
      setTimeout(res, 300);
    });
    if (cnt) {
      const lum = lumSum / cnt, over = overRatio / cnt, sharp = sharpSum / cnt;
      if (lum < 50) items2.push({ level: "warn", text: `画面偏暗（平均亮度 ${Math.round(lum)}/255）→ 建议顺光补光。` });
      if (over > 0.18) items2.push({ level: "warn", text: `过曝面积偏大（${Math.round(over * 100)}%）→ 逆光会影响足部追踪。` });
      if (sharp < 5) items2.push({ level: "warn", text: `画面清晰度偏低（${sharp.toFixed(1)}）→ 可能存在动态模糊。` });
      if (W < 640 || H < 360) items2.push({ level: "warn", text: `分辨率 ${W}×${H} 偏低，建议使用 720p 及以上。` });
      if (!items2.length) items2.push({ level: "ok", text: `画面曝光与清晰度良好（亮度 ${Math.round(lum)}/255 · 清晰度 ${sharp.toFixed(1)}）。` });
    }
  } catch (e) { console.warn(e); }

  items.push({ level: "info", text: "正侧机位垂直度无法由程序自动验证：请确认镜头正对车身侧面且未明显斜拍。" });
  S.quality = items.concat(items2);
  box.innerHTML = "";
  for (const it of S.quality) {
    const el = document.createElement("div");
    el.className = "find " + it.level;
    el.innerHTML = `<p style="margin:0">${escapeHtml(it.text)}</p>`;
    box.appendChild(el);
  }
}

// ---------- 导出 ----------
$("btnExportCsv").onclick = () => {
  if (!S.analysis) return;
  const csv = buildCSV(S.rec.meta, S.analysis);
  download(`逐帧_${safeName(S.rec.meta.name)}_${stamp()}.csv`, csv, "text/csv");
  showToast("已导出逐帧 CSV 数据文件", "ok");
};
$("btnExportReport").onclick = () => {
  if (!S.analysis) return;
  const html = buildReportHTML(S.rec.meta, S.analysis, S.analysis.findings);
  download(`交付报告_${safeName(S.rec.meta.name)}_${stamp()}.html`, html, "text/html");
  showToast("已生成客户级交付报告（HTML / 可直接打印 PDF）", "ok");
};

// ---------- 曲柄相位并排对比 ----------
function stopCompare() {
  if (S.cmp) {
    cancelAnimationFrame(S.cmp.raf);
    S.cmp = null;
  }
  S.cmpPaused = false;
  if ($("btnCmpPause")) {
    $("btnCmpPause").disabled = true;
    $("btnCmpPause").textContent = "暂停";
  }
}

$("btnCompare").onclick = async () => {
  if (!S.rec) return;
  const others = (await api("/api/records")).filter((r) => r.id !== S.rec.id && r.hasVideo);
  const sel = $("cmpSelB");
  sel.innerHTML = others.length
    ? '<option value="">选择另一条记录进行对比…</option>' + others.map((r) => `<option value="${r.id}">${escapeHtml(r.name)}（${new Date(r.createdAt).toLocaleDateString("zh-CN")}）</option>`).join("")
    : '<option value="">暂无其他可对比记录</option>';
  $("cmpNameA").textContent = S.rec.meta.name || "当前记录";
  if ($("cmpNamePillA")) $("cmpNamePillA").textContent = S.rec.meta.name || "当前记录";
  $("cmpNameB").textContent = "待选择记录 B";
  $("cmpStatus").textContent = "";
  showView("compare");
};

async function loadAnalysisFor(id) {
  const r = await api("/api/records/" + id);
  const rec = { id, meta: r.meta, frameTimes: r.landmarks?.frameTimes || [], raw: r.landmarks?.raw || {}, pts: r.landmarks?.pts || {} };
  const meta = rec.meta;
  const W = meta.video?.width || 1280, H = meta.video?.height || 720;
  const dur = meta.video?.duration || rec.frameTimes[rec.frameTimes.length - 1] || 0;
  let a = meta.clipStart ?? 0, b = meta.clipEnd ?? dur;
  if (!(b > a)) { a = 0; b = dur; }
  const gs = [];
  for (let g = 0; g < rec.frameTimes.length; g++) if (rec.frameTimes[g] >= a - 1e-4 && rec.frameTimes[g] <= b + 1e-4) gs.push(g);
  const frames = gs.map((g) => ({ t: rec.frameTimes[g], g, pts: clonePts(rec.pts[g]) }));
  const data = buildFrameData(frames, W, H);
  const bbPx = meta.bb ? { x: meta.bb.x * W, y: meta.bb.y * H } : null;
  const cyclesRes = findCycles(frames, data, bbPx);
  const summary = summarize(cyclesRes.cycles || []);
  return { rec, frames, data, cyclesRes, summary, W, H };
}

function findFrameAtTime(an, tCur) {
  let best = -1, bd = Infinity;
  for (let i = 0; i < an.frames.length; i++) {
    const d = Math.abs(an.frames[i].t - tCur);
    if (d < bd) { bd = d; best = i; }
  }
  return bd <= 0.12 ? best : -1;
}

function drawCmpOverlay(videoEl, canvasEl, an, tCur, color) {
  const host = videoEl.parentElement;
  const W = host.clientWidth, H = host.clientHeight;
  if (!W || !H) return null;
  const dpr = window.devicePixelRatio || 1;
  if (canvasEl.width !== Math.round(W * dpr) || canvasEl.height !== Math.round(H * dpr)) {
    canvasEl.width = Math.round(W * dpr);
    canvasEl.height = Math.round(H * dpr);
  }
  const ctx = canvasEl.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);

  const idx = findFrameAtTime(an, tCur);
  if (idx < 0) return null;
  const R = elContentRect(videoEl, host);
  const X = (nx) => R.x + nx * R.w;
  const Y = (ny) => R.y + ny * R.h;
  const pts = an.frames[idx].pts;

  drawSkeletonLayer(ctx, pts, X, Y, R, an.rec.meta.bb, {
    showSkel: true,
    showAngles: true,
    showTrail: false,
    primaryColor: color,
    judgeFn: () => color,
  });

  for (const k of POINT_KEYS) {
    const p = pts[k];
    if (!p?.valid) continue;
    ctx.beginPath();
    ctx.arc(X(p.x), Y(p.y), 4, 0, Math.PI * 2);
    ctx.fillStyle = p.source === "interp" ? COLORS.near : color;
    ctx.fill();
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 1.4;
    ctx.stroke();
  }
  return an.data[idx]?.m || null;
}

function renderCmpDelta(A, B, mA, mB) {
  const box = $("cmpDeltaBox");
  if (!box) return;
  box.innerHTML = JUDGED.map((j) => {
    const mk = j.key;
    const label = METRICS[mk].label;
    const medA = A.summary?.metrics?.[mk]?.[j.pick]?.median;
    const medB = B.summary?.metrics?.[mk]?.[j.pick]?.median;
    const diffMed = medA != null && medB != null ? medB - medA : null;
    const instA = mA?.[mk];
    const instB = mB?.[mk];
    const diffCls = diffMed == null ? "" : diffMed > 0.2 ? "up" : diffMed < -0.2 ? "down" : "";
    const sign = diffMed != null && diffMed > 0 ? "+" : "";
    return `<div class="delta-card">
      <div class="delta-k">${label}（${j.stat}）</div>
      <div class="delta-row"><span>A 中位数</span><span class="delta-a">${fmt1(medA)}°</span></div>
      <div class="delta-row"><span>B 中位数</span><span class="delta-b">${fmt1(medB)}°</span></div>
      <div class="delta-row"><span class="muted">当前相位瞬时</span><span class="muted">${fmt1(instA)}° / ${fmt1(instB)}°</span></div>
      <span class="delta-diff ${diffCls}">Δ ${diffMed != null ? sign + diffMed.toFixed(1) + "°" : "—"}</span>
    </div>`;
  }).join("");
}

function renderCompareAtPhase(deg) {
  if (!S.cmp) return;
  const cmp = S.cmp;
  const phase = ((deg % 360) + 360) % 360 / 360;
  const tA = cmp.t0A + phase * cmp.durA;
  const tB = cmp.t0B + phase * cmp.durB;
  const vA = $("cmpVideoA"), vB = $("cmpVideoB");
  try { if (Math.abs(vA.currentTime - tA) > 0.008) vA.currentTime = tA; } catch {}
  try { if (Math.abs(vB.currentTime - tB) > 0.008) vB.currentTime = tB; } catch {}
  const mA = drawCmpOverlay(vA, $("cmpCanvasA"), cmp.A, tA, COLORS.accent);
  const mB = drawCmpOverlay(vB, $("cmpCanvasB"), cmp.B, tB, COLORS.ok);
  renderCmpDelta(cmp.A, cmp.B, mA, mB);
  const stage = phaseStageName(deg);
  if ($("cmpPhaseLabel")) $("cmpPhaseLabel").textContent = `${Math.round(deg)}°${stage ? " · " + stage : ""}`;
  if ($("cmpPhaseRange")) $("cmpPhaseRange").value = String(Math.round(deg));
}

bindSegGroup("cmpSpeedSwitch", (val) => { S.cmpSpeed = Number(val) || 0.5; });
$("btnCmpStop").onclick = () => { stopCompare(); $("cmpStatus").textContent = "已停止对比回放"; };
$("btnCmpPause").onclick = () => {
  if (!S.cmp) return;
  S.cmpPaused = !S.cmpPaused;
  $("btnCmpPause").textContent = S.cmpPaused ? "继续" : "暂停";
  if (!S.cmpPaused) S.cmp.lastTick = performance.now();
};
$("cmpPhaseRange").addEventListener("input", () => {
  if (!S.cmp) return;
  S.cmpPaused = true;
  $("btnCmpPause").textContent = "继续";
  S.cmpPhaseDeg = Number($("cmpPhaseRange").value) || 0;
  renderCompareAtPhase(S.cmpPhaseDeg);
});

$("btnCmpStart").onclick = async () => {
  const idB = $("cmpSelB").value;
  if (!idB) { $("cmpStatus").textContent = "请先选择要对比的记录 B。"; return; }
  if (!S.analysis) { $("cmpStatus").textContent = "当前记录 A 暂无分析数据。"; return; }
  $("cmpStatus").textContent = "正在对齐曲柄相位并载入视频…";
  try {
    const A = {
      rec: S.rec,
      frames: S.analysis.frames,
      data: S.analysis.data,
      cyclesRes: S.analysis.cyclesRes,
      summary: S.analysis.summary,
      W: S.rec.meta.video?.width,
      H: S.rec.meta.video?.height,
    };
    const B = await loadAnalysisFor(idB);
    const cycA = (A.cyclesRes.cycles || []).find((c) => c.valid) || (A.cyclesRes.cycles || [])[0];
    const cycB = (B.cyclesRes.cycles || []).find((c) => c.valid) || (B.cyclesRes.cycles || [])[0];
    if (!cycA || !cycB) {
      $("cmpStatus").textContent = "至少有一条记录未分出完整周期，请先完成五通标定。";
      return;
    }
    const vA = $("cmpVideoA"), vB = $("cmpVideoB");
    $("cmpNameA").textContent = A.rec.meta.name || "记录 A";
    $("cmpNameB").textContent = B.rec.meta.name || "记录 B";
    vA.src = await recordVideoSrc(A.rec.id);
    vB.src = await recordVideoSrc(idB);
    await Promise.all([waitMeta(vA), waitMeta(vB)]);
    stopCompare();
    const t0A = cycA.tStart, durA = Math.max(0.05, cycA.tEnd - cycA.tStart);
    const t0B = cycB.tStart, durB = Math.max(0.05, cycB.tEnd - cycB.tStart);
    const cmp = { A, B, t0A, t0B, durA, durB, raf: 0, lastTick: performance.now() };
    S.cmp = cmp;
    S.cmpPaused = false;
    S.cmpPhaseDeg = 0;
    $("btnCmpPause").disabled = false;
    $("btnCmpPause").textContent = "暂停";
    $("cmpStatus").textContent = `已对齐 TDC 上止点：A 圈 ${durA.toFixed(2)}s · B 圈 ${durB.toFixed(2)}s（可随时暂停拖动相位条）`;

    const tick = () => {
      if (S.cmp !== cmp) return;
      const now = performance.now();
      const dt = (now - cmp.lastTick) / 1000;
      cmp.lastTick = now;
      if (!S.cmpPaused) {
        S.cmpPhaseDeg = (S.cmpPhaseDeg + (dt * S.cmpSpeed / cmp.durA) * 360) % 360;
        renderCompareAtPhase(S.cmpPhaseDeg);
      }
      cmp.raf = requestAnimationFrame(tick);
    };
    renderCompareAtPhase(0);
    cmp.raf = requestAnimationFrame(tick);
  } catch (e) {
    console.error(e);
    $("cmpStatus").textContent = "对比失败：" + e.message;
  }
};

function waitMeta(v) {
  return new Promise((res) => {
    if (v.readyState >= 1) return res();
    v.addEventListener("loadedmetadata", res, { once: true });
    v.addEventListener("error", res, { once: true });
  });
}

// ---------- 交互式聚光灯引导（首次进入自动弹出，右上角可随时重看） ----------
const TOUR_KEY = "tt_bikefit_tour_v1";
const TOUR_STEPS = [
  {
    target: () => $("deckPrimary"),
    title: "核心设定与五通标定就在画布正上方",
    desc: "在这里一键切换大组公路 / TT 铁三、舒适 / 中立 / 激进档位及近侧腿，参考范围与评估即时重算。首次分析记得点击右侧「点选五通」标定牙盘中心。",
  },
  {
    target: () => $("deckWorkbench"),
    wb: "keypoints",
    title: "四合一高级工作台 · 即点即开",
    desc: "关键点精调（9 个关节横向排列）、裁剪分析区间、选择识别模型（Lite / Full / Heavy）、Frame Geo 车设与工况全部收在这里，展开即贴在骑行画面上方，用完点击即可收起。",
  },
  {
    target: () => $("videoWrap"),
    closeWb: true,
    title: "直接拖点精调 + 一键导出交付报告",
    desc: "在骑行画面上直接拖动任意关节点会自动弹出 2.6× 光学放大镜；下方提供综合评分靶区、遥测曲线与每圈明细，右上角可随时导出可打印的客户级交付报告。",
  },
];

function positionTourStep(idx) {
  const step = TOUR_STEPS[idx];
  const layer = $("tourLayer");
  const spot = $("tourSpotlight");
  const card = $("tourCard");
  if (!step || !layer || !spot || !card) return;
  const el = step.target();
  if (!el) return;
  const r = el.getBoundingClientRect();
  const pad = 6;
  const sx = Math.max(4, r.left - pad);
  const sy = Math.max(4, r.top - pad);
  const sw = Math.min(window.innerWidth - sx - 4, r.width + pad * 2);
  const sh = Math.min(window.innerHeight - sy - 4, r.height + pad * 2);
  spot.style.left = `${sx}px`;
  spot.style.top = `${sy}px`;
  spot.style.width = `${Math.max(40, sw)}px`;
  spot.style.height = `${Math.max(36, sh)}px`;

  $("tourStepBadge").textContent = `${idx + 1} / ${TOUR_STEPS.length}`;
  $("tourTitle").textContent = step.title;
  $("tourDesc").textContent = step.desc;
  $("btnTourPrev").disabled = idx === 0;
  $("btnTourNext").textContent = idx === TOUR_STEPS.length - 1 ? "开始分析" : "下一步";
  $("tourDots").innerHTML = TOUR_STEPS.map((_, i) => `<span class="tour-dot${i === idx ? " active" : ""}"></span>`).join("");

  const cw = card.offsetWidth || 360;
  const ch = card.offsetHeight || 175;
  let cx = clamp(r.left + Math.min(r.width / 2, 260) - cw / 2, 12, window.innerWidth - cw - 12);
  let cy = r.bottom + 16;
  if (cy + ch > window.innerHeight - 12) {
    cy = r.top - ch - 16;
  }
  if (cy < 62) {
    // Fallback when target fills viewport height (e.g., video stage): anchor neatly bottom-right inside viewport
    cy = Math.max(66, window.innerHeight - ch - 24);
    cx = clamp(window.innerWidth - cw - 28, 12, window.innerWidth - cw - 12);
  }
  card.style.left = `${cx}px`;
  card.style.top = `${cy}px`;
}

function showTourStep(idx) {
  const step = TOUR_STEPS[idx];
  if (!step) return;
  S.tourIdx = idx;
  if (step.wb) {
    S.tourOpenedWb = true;
    openWorkbench(step.wb, { forceOpen: true });
  } else if (step.closeWb && S.tourOpenedWb) {
    openWorkbench(null);
    S.tourOpenedWb = false;
  }
  $("tourLayer").hidden = false;
  const el = step.target();
  if (el) {
    const r = el.getBoundingClientRect();
    if (r.top < 54 || r.bottom > window.innerHeight - 10) {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }
  requestAnimationFrame(() => requestAnimationFrame(() => positionTourStep(idx)));
}

function startTour(force = false) {
  if ($("view-record").hidden) return;
  if (!force && localStorage.getItem(TOUR_KEY)) return;
  S.tourOpenedWb = false;
  window.scrollTo({ top: 0, behavior: "auto" });
  showTourStep(0);
}

function closeTour(markDone = true) {
  S.tourIdx = -1;
  if ($("tourLayer")) $("tourLayer").hidden = true;
  if (S.tourOpenedWb) {
    openWorkbench(null);
    S.tourOpenedWb = false;
  }
  if (markDone) {
    try { localStorage.setItem(TOUR_KEY, "1"); } catch {}
    if (S.rec && !S.rec.meta.bb) startPickBB();
  }
}

if ($("btnTour")) $("btnTour").onclick = () => startTour(true);
if ($("btnTourSkip")) $("btnTourSkip").onclick = () => closeTour(true);
if ($("btnTourPrev")) $("btnTourPrev").onclick = () => { if (S.tourIdx > 0) showTourStep(S.tourIdx - 1); };
if ($("btnTourNext")) $("btnTourNext").onclick = () => {
  if (S.tourIdx < TOUR_STEPS.length - 1) showTourStep(S.tourIdx + 1);
  else closeTour(true);
};

// 工作台选项卡与流程条点击绑定
document.querySelectorAll(".wb-tab[data-wb]").forEach((btn) => {
  btn.addEventListener("click", () => openWorkbench(btn.dataset.wb));
});
if ($("wbCloseBtn")) $("wbCloseBtn").onclick = () => openWorkbench(null);

const wbWrap = $("deckWorkbench");
if (wbWrap) {
  for (const ev of ["dragenter", "dragover"]) wbWrap.addEventListener(ev, (e) => { e.preventDefault(); });
  wbWrap.addEventListener("drop", (e) => {
    const f = e.dataTransfer?.files?.[0];
    if (f && /\.json$/i.test(f.name)) {
      e.preventDefault();
      openWorkbench("setup", { forceOpen: true });
      importFrameGeoFile(f);
    }
  });
}

document.querySelectorAll("#studioStepper [data-step]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const step = btn.dataset.step;
    if (step === "preset") {
      $("deckPrimary")?.scrollIntoView({ behavior: "smooth", block: "center" });
      $("deckPrimary")?.animate?.([{ boxShadow: "inset 0 0 0 1px rgba(244,77,25,0)" }, { boxShadow: "inset 0 0 0 1.5px rgba(244,77,25,0.75)" }, { boxShadow: "inset 0 0 0 1px rgba(244,77,25,0)" }], { duration: 650 });
    } else if (step === "detect") {
      openWorkbench("detect", { forceOpen: true });
    } else if (step === "bb") {
      startPickBB();
    } else if (step === "report") {
      $("verdictCard")?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  });
});

// ---------- 启动 ----------
loadRecords();
updateUndoBadge();
window.addEventListener("scroll", () => { if (S.tourIdx >= 0) positionTourStep(S.tourIdx); }, { passive: true });
window.addEventListener("resize", () => {
  drawOverlay();
  drawTimeline();
  if (S.analysis) drawChart();
  if (S.cmp && S.cmpPaused) renderCompareAtPhase(S.cmpPhaseDeg);
  if (S.tourIdx >= 0) positionTourStep(S.tourIdx);
});

// 调试钩子
window.__TT = { S, reanalyze, goFrame, saveMeta, saveLandmarks, renderFrameGeo, openRecord, showView, renderCompareAtPhase, showToast, setPipelineBanner, openWorkbench, startTour };
