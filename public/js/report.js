// 导出：逐帧 CSV（兼容原格式） + 商业级可打印 HTML 客户交付报告（100% 离线自包含）
import { POINT_KEYS, METRIC_KEYS, METRICS, DISCLAIMER, angleDeg, inclineDeg, judgeValue } from "./metrics.js";
import { fitSettings, disciplineLabel, styleLabel, JUDGED, getRange } from "./ranges.js";
import { frameGeoLines } from "./framegeo.js";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const f1 = (v) => (v == null || !isFinite(v) ? "" : Number(v).toFixed(1));
const ts = (t) => (t == null ? "" : Number(t).toFixed(3));
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

export function buildCSV(record, analysis) {
  const { frames, data, cyclesRes } = analysis;
  const head = ["frame", "time_s", ...METRIC_KEYS.map((k) => k + "_deg"), "phase_rad", "cycle_index", "frame_clean"];
  for (const k of POINT_KEYS) head.push(k + "_x", k + "_y", k + "_valid", k + "_source");
  const rows = [head.join(",")];
  const cycleOf = new Array(frames.length).fill("");
  for (let ci = 0; ci < (cyclesRes.cycles || []).length; ci++) {
    const c = cyclesRes.cycles[ci];
    for (let i = c.startIdx; i <= c.endIdx; i++) cycleOf[i] = ci + 1;
  }
  for (let i = 0; i < frames.length; i++) {
    const d = data[i];
    const row = [i + 1, ts(frames[i].t)];
    for (const k of METRIC_KEYS) row.push(f1(d.m[k]));
    row.push(cyclesRes.phase?.[i] != null ? Number(cyclesRes.phase[i]).toFixed(4) : "");
    row.push(cycleOf[i]);
    row.push(d.clean ? 1 : 0);
    for (const k of POINT_KEYS) {
      const p = frames[i].pts?.[k] || {};
      row.push(p.valid ? Number(p.x).toFixed(5) : "", p.valid ? Number(p.y).toFixed(5) : "", p.valid ? 1 : 0, p.source || "missing");
    }
    rows.push(row.join(","));
  }
  return "\uFEFF" + rows.join("\r\n");
}

function statusColor(level) {
  if (level === "ok") return "#10e58b";
  if (level === "near") return "#f5b427";
  if (level === "bad" || level === "out") return "#ff4d6d";
  return "#00d9ff";
}

function svgArcPath(a, b, c, r) {
  const a1 = Math.atan2(a.y - b.y, a.x - b.x);
  const a2 = Math.atan2(c.y - b.y, c.x - b.x);
  let diff = a2 - a1;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  const x1 = b.x + Math.cos(a1) * r, y1 = b.y + Math.sin(a1) * r;
  const x2 = b.x + Math.cos(a2) * r, y2 = b.y + Math.sin(a2) * r;
  const sweep = diff >= 0 ? 1 : 0;
  const mid = a1 + diff / 2;
  return {
    sector: `M ${b.x.toFixed(1)} ${b.y.toFixed(1)} L ${x1.toFixed(1)} ${y1.toFixed(1)} A ${r} ${r} 0 0 ${sweep} ${x2.toFixed(1)} ${y2.toFixed(1)} Z`,
    arc: `M ${x1.toFixed(1)} ${y1.toFixed(1)} A ${r} ${r} 0 0 ${sweep} ${x2.toFixed(1)} ${y2.toFixed(1)}`,
    mid,
  };
}

function buildPostureSVG(meta, analysis) {
  const { frames, cyclesRes, summary, settings } = analysis;
  const valid = (cyclesRes.cycles || []).filter((c) => c.valid);
  // Pick representative max-knee frame closest to median
  let repIdx = null;
  const medKnee = summary?.metrics?.kneeInterior?.max?.median;
  if (valid.length && medKnee != null) {
    let bestD = Infinity;
    for (const c of valid) {
      const v = c.extremes?.kneeInterior?.max;
      const idx = c.extremes?.kneeInterior?.maxIdx;
      if (v != null && idx != null && Math.abs(v - medKnee) < bestD) { bestD = Math.abs(v - medKnee); repIdx = idx; }
    }
  }
  if (repIdx == null) repIdx = frames.findIndex((f) => f.pts?.hip?.valid && f.pts?.knee?.valid && f.pts?.shoulder?.valid);
  if (repIdx < 0 || !frames[repIdx]) return "";

  const f = frames[repIdx];
  const pts = f.pts || {};
  const VW = meta.video?.width || 1280, VH = meta.video?.height || 720;
  const rawPts = [];
  for (const k of POINT_KEYS) if (pts[k]?.valid) rawPts.push({ x: pts[k].x * VW, y: pts[k].y * VH });
  if (meta.bb) rawPts.push({ x: meta.bb.x * VW, y: meta.bb.y * VH });
  if (rawPts.length < 4) return "";

  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const p of rawPts) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  const padX = Math.max(80, (maxX - minX) * 0.28);
  const padY = Math.max(60, (maxY - minY) * 0.22);
  const bw = Math.max(1, maxX - minX + padX * 2);
  const bh = Math.max(1, maxY - minY + padY * 2);
  const W = 720, H = 310;
  const s = Math.min((W - 60) / bw, (H - 44) / bh);
  const ox = (W - bw * s) / 2 - (minX - padX) * s;
  const oy = (H - bh * s) / 2 - (minY - padY) * s;
  const map = (p) => (p?.valid ? { x: p.x * VW * s + ox, y: p.y * VH * s + oy } : null);

  const P = {};
  for (const k of POINT_KEYS) P[k] = map(pts[k]);
  const bb = meta.bb ? { x: meta.bb.x * VW * s + ox, y: meta.bb.y * VH * s + oy } : null;

  const colOf = (mk, val) => {
    // Frame #repIdx is the max-knee BDC frame: judge knee/torso/elbow, keep instant hipAngle calm cyan (BDC hip is naturally open!)
    if (mk === "hipAngle") return "#00d9ff";
    const j = judgeValue(val, getRange(settings.discipline, settings.style, mk));
    return j ? statusColor(j.status) : "#00d9ff";
  };

  const links = [["shoulder", "elbow"], ["elbow", "wrist"], ["shoulder", "hip"], ["hip", "knee"], ["knee", "ankle"], ["ankle", "heel"], ["ankle", "ball"], ["heel", "ball"]];
  const linesSvg = links
    .filter(([a, b]) => P[a] && P[b])
    .map(([a, b]) => `<line x1="${P[a].x.toFixed(1)}" y1="${P[a].y.toFixed(1)}" x2="${P[b].x.toFixed(1)}" y2="${P[b].y.toFixed(1)}" stroke="#38e8ff" stroke-width="3.2" stroke-linecap="round"/>`)
    .join("");

  const arcs = [];
  const pills = [];
  const pushPill = (txt, cx, cy, col) => {
    const w = Math.max(66, txt.length * 8 + 16);
    const x = clamp(cx - w / 2, 10, W - w - 10);
    const y = clamp(cy - 11, 10, H - 30);
    pills.push(`<g><rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w}" height="22" rx="6" fill="#070c14" stroke="${col}" stroke-width="1.2"/>
      <text x="${(x + w / 2).toFixed(1)}" y="${(y + 15).toFixed(1)}" text-anchor="middle" fill="#f1f5f9" font-family="Segoe UI,PingFang SC,Microsoft YaHei,sans-serif" font-size="11.2" font-weight="600">${esc(txt)}</text></g>`);
  };

  if (P.hip && P.knee && P.ankle) {
    const d = angleDeg(P.hip, P.knee, P.ankle);
    const col = colOf("kneeInterior", d);
    const ap = svgArcPath(P.hip, P.knee, P.ankle, 28);
    arcs.push(`<path d="${ap.sector}" fill="${col}" fill-opacity="0.18"/><path d="${ap.arc}" fill="none" stroke="${col}" stroke-width="2"/>`);
    pushPill(`膝 ${d.toFixed(1)}°`, P.knee.x + Math.cos(ap.mid) * 58, P.knee.y + Math.sin(ap.mid) * 52, col);
  }
  if (P.shoulder && P.hip && P.knee) {
    const d = angleDeg(P.shoulder, P.hip, P.knee);
    const col = colOf("hipAngle", d);
    const ap = svgArcPath(P.shoulder, P.hip, P.knee, 26);
    arcs.push(`<path d="${ap.sector}" fill="${col}" fill-opacity="0.18"/><path d="${ap.arc}" fill="none" stroke="${col}" stroke-width="2"/>`);
    pushPill(`髋 ${d.toFixed(1)}°`, P.hip.x + Math.cos(ap.mid) * 54, P.hip.y + Math.sin(ap.mid) * 44, col);
  }
  if (P.shoulder && P.elbow && P.wrist) {
    const d = angleDeg(P.shoulder, P.elbow, P.wrist);
    const col = colOf("elbowAngle", d);
    const ap = svgArcPath(P.shoulder, P.elbow, P.wrist, 22);
    arcs.push(`<path d="${ap.sector}" fill="${col}" fill-opacity="0.18"/><path d="${ap.arc}" fill="none" stroke="${col}" stroke-width="2"/>`);
    pushPill(`肘 ${d.toFixed(1)}°`, P.elbow.x + Math.cos(ap.mid) * 48, P.elbow.y + Math.sin(ap.mid) * 40 + 6, col);
  }
  if (P.shoulder && P.hip) {
    const d = inclineDeg(P.hip, P.shoulder);
    const col = colOf("torsoIncline", d);
    const sign = P.shoulder.x >= P.hip.x ? 1 : -1;
    const ref = { x: P.hip.x + sign * 86, y: P.hip.y };
    const ap = svgArcPath(ref, P.hip, P.shoulder, 46);
    arcs.push(`<line x1="${P.hip.x.toFixed(1)}" y1="${P.hip.y.toFixed(1)}" x2="${ref.x.toFixed(1)}" y2="${ref.y.toFixed(1)}" stroke="${col}" stroke-opacity="0.6" stroke-width="1.3" stroke-dasharray="4 4"/>
      <path d="${ap.arc}" fill="none" stroke="${col}" stroke-width="2"/>`);
    pushPill(`躯干 ${d.toFixed(1)}°`, (P.hip.x + P.shoulder.x) / 2, Math.min(P.hip.y, P.shoulder.y) - 22, col);
  }

  let bbSvg = "";
  if (bb) {
    const r = P.pedal ? Math.hypot(P.pedal.x - bb.x, P.pedal.y - bb.y) : 34;
    bbSvg = `<circle cx="${bb.x.toFixed(1)}" cy="${bb.y.toFixed(1)}" r="${r.toFixed(1)}" fill="none" stroke="rgba(245,180,39,0.38)" stroke-dasharray="4 4" stroke-width="1.3"/>
      ${P.pedal ? `<line x1="${bb.x.toFixed(1)}" y1="${bb.y.toFixed(1)}" x2="${P.pedal.x.toFixed(1)}" y2="${P.pedal.y.toFixed(1)}" stroke="#f5b427" stroke-width="2.6" stroke-linecap="round"/>` : ""}
      <circle cx="${bb.x.toFixed(1)}" cy="${bb.y.toFixed(1)}" r="6" fill="none" stroke="#f5b427" stroke-width="1.8"/>
      <circle cx="${bb.x.toFixed(1)}" cy="${bb.y.toFixed(1)}" r="2" fill="#f5b427"/>
      <text x="${(bb.x + 11).toFixed(1)}" y="${(bb.y + 14).toFixed(1)}" fill="#f5b427" font-family="Cascadia Mono,Consolas,monospace" font-size="10" font-weight="700">BB</text>`;
  }

  const nodesSvg = POINT_KEYS.filter((k) => P[k]).map((k) =>
    `<circle cx="${P[k].x.toFixed(1)}" cy="${P[k].y.toFixed(1)}" r="4.8" fill="#070c14" stroke="${k === "pedal" ? "#f5b427" : "#00d9ff"}" stroke-width="2.2"/>`
  ).join("");

  return `<div class="diagram-card">
    <div class="diagram-head">
      <span>代表帧实测骨骼矢量投影图</span>
      <span class="mono">FRAME #${repIdx + 1} · t=${ts(f.t)}s · 2D PROJECTION</span>
    </div>
    <svg viewBox="0 0 ${W} ${H}" class="posture-svg" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <pattern id="bpGrid" width="28" height="28" patternUnits="userSpaceOnUse">
          <path d="M 28 0 L 0 0 0 28" fill="none" stroke="rgba(0,217,255,0.08)" stroke-width="1"/>
        </pattern>
      </defs>
      <rect width="${W}" height="${H}" fill="#070c15"/>
      <rect width="${W}" height="${H}" fill="url(#bpGrid)"/>
      ${bbSvg}
      ${arcs.join("")}
      <g opacity="0.24" stroke="#00d9ff" stroke-width="9" stroke-linecap="round">${links.filter(([a, b]) => P[a] && P[b]).map(([a, b]) => `<line x1="${P[a].x.toFixed(1)}" y1="${P[a].y.toFixed(1)}" x2="${P[b].x.toFixed(1)}" y2="${P[b].y.toFixed(1)}"/>`).join("")}</g>
      ${linesSvg}
      ${nodesSvg}
      ${pills.join("")}
    </svg>
  </div>`;
}

function buildReportGauge(val, range, level) {
  if (val == null || !isFinite(val) || !range) return "";
  const [lo, hi] = range;
  const span = Math.max(4, hi - lo);
  const margin = Math.max(2, span * 0.25);
  const minS = Math.min(lo - span * 0.85, val - 4);
  const maxS = Math.max(hi + span * 0.85, val + 4);
  const tot = Math.max(1, maxS - minS);
  const pct = (x) => clamp(((x - minS) / tot) * 100, 0, 100);
  const col = statusColor(level);
  return `<div class="rg-wrap">
    <div class="rg-track">
      <div class="rg-near" style="left:${pct(lo - margin).toFixed(1)}%;width:${(pct(hi + margin) - pct(lo - margin)).toFixed(1)}%"></div>
      <div class="rg-zone" style="left:${pct(lo).toFixed(1)}%;width:${Math.max(4, pct(hi) - pct(lo)).toFixed(1)}%"></div>
      <div class="rg-dot" style="left:${clamp(pct(val), 3, 97).toFixed(1)}%;background:${col}"></div>
    </div>
    <div class="rg-ticks"><span>${Math.floor(minS)}°</span><span style="color:#0a8754;font-weight:700">目标 ${lo}–${hi}°</span><span>${Math.ceil(maxS)}°</span></div>
  </div>`;
}

export function buildReportHTML(record, analysis, findings) {
  const meta = record?.meta ?? record ?? {};
  const { summary, cyclesRes } = analysis;
  const fit = fitSettings(meta);
  const fitTxt = `${disciplineLabel(fit.discipline)} · ${styleLabel(fit.discipline, fit.style)}`;
  const gen = new Date();

  const metricFindings = findings.filter((f) => !!f.metric);
  const overall = findings.find((f) => f.id === "overall");
  const others = findings.filter((f) => f.id !== "overall" && !f.metric && f.id !== "disclaimer");
  const okN = metricFindings.filter((x) => x.level === "ok").length;
  const nearN = metricFindings.filter((x) => x.level === "near").length;
  const total = metricFindings.length;
  const score = total ? Math.round(((okN + nearN * 0.5) / total) * 100) : 0;
  const ringCol = overall ? statusColor(overall.level) : "#00d9ff";
  const r = 34, circ = 2 * Math.PI * r;
  const dashOff = circ * (1 - score / 100);
  const firstFix = metricFindings.find((x) => x.level === "bad") || metricFindings.find((x) => x.level === "near");

  const stLabels = { raceDistance: "比赛距离", power: "目标功率", cadence: "平均踏频", feeling: "主观感受", bikeConfig: "调整备注" };
  const setupItems = Object.entries(meta.setup || {})
    .filter(([, v]) => v !== "" && v != null)
    .map(([k, v]) => `<div class="spec-row"><span class="k">${esc(stLabels[k] || k)}</span><span class="v">${esc(v)}</span></div>`)
    .join("");
  const fgItems = (meta.frameGeo ? frameGeoLines(meta.frameGeo) : [])
    .map(([k, v]) => `<div class="spec-row"><span class="k">${esc(k)}</span><span class="v">${esc(v)}</span></div>`)
    .join("");

  const metricCardsHtml = metricFindings.map((f) => {
    const jd = JUDGED.find((j) => j.key === f.metric);
    const val = jd ? summary.metrics[f.metric]?.[jd.pick]?.median : null;
    const range = getRange(fit.discipline, fit.style, f.metric);
    const col = statusColor(f.level);
    return `<div class="m-card" style="border-top-color:${col}">
      <div class="m-head"><span class="m-title">${esc(f.title)}</span><span class="pill ${f.level || "info"}">${esc(f.statusText || "")}</span></div>
      <div class="m-val-row"><span class="m-val">${esc(f.valueText)}</span><span class="m-range">${range ? `参考 ${range[0]}–${range[1]}°` : ""}</span></div>
      ${buildReportGauge(val, range, f.level)}
      ${f.advice ? `<div class="m-adv">${esc(f.advice)}</div>` : ""}
      <div class="m-meta">
        ${f.evidence ? `<p><b>依据：</b>${esc(f.evidence.replace(/^依据：/, ""))}</p>` : ""}
        ${f.doubt ? `<p><b>疑点：</b>${esc(f.doubt.replace(/^疑点：/, ""))}</p>` : ""}
        ${f.retest ? `<p><b>复测：</b>${esc(f.retest)}</p>` : ""}
      </div>
    </div>`;
  }).join("");

  const sumRows = METRIC_KEYS.map((k) => {
    const s = summary.metrics[k];
    if (!s || !s.max) return `<tr><td>${METRICS[k].label}</td><td colspan="4">无数据</td></tr>`;
    return `<tr><td><b>${METRICS[k].label}</b> <span class="muted">(${METRICS[k].note})</span></td>
      <td class="mono"><b>${f1(s.max.median)}°</b></td><td class="mono">${f1(s.max.lo)}–${f1(s.max.hi)}°</td>
      <td class="mono"><b>${f1(s.min.median)}°</b></td><td class="mono">${f1(s.min.lo)}–${f1(s.min.hi)}°</td></tr>`;
  }).join("");

  const cycRows = (cyclesRes.cycles || []).map((c, i) => `<tr>
      <td class="mono"><b>C${i + 1}</b></td><td class="mono">${ts(analysis.frames[c.startIdx].t)}</td><td class="mono">${ts(analysis.frames[c.endIdx].t)}</td>
      <td class="mono">#${c.tdcIdx + 1}</td><td class="mono">${c.bdcIdx != null ? "#" + (c.bdcIdx + 1) : "—"}</td><td class="mono">${c.maxKneeIdx != null ? "#" + (c.maxKneeIdx + 1) : "—"}</td>
      <td class="mono">${f1(c.extremes.kneeInterior.max)}°</td><td class="mono">${f1(c.extremes.kneeInterior.min)}°</td>
      <td class="mono">${f1(c.extremes.hipAngle.min)}°</td><td class="mono">${f1(c.extremes.torsoIncline.min)}°</td>
      <td class="mono">${(c.coverage * 100).toFixed(0)}%</td><td><span class="pill ${c.valid ? "ok" : "near"}">${c.valid ? "有效" : "无效"}</span></td></tr>`).join("");

  const otherHtml = others.map((f) => `<div class="note-box ${f.level || "info"}"><b>${esc(f.title)}</b>${f.text ? ` — ${esc(f.text)}` : ""}</div>`).join("");

  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<title>TT·BIKEFIT 专业评估报告 — ${esc(meta.name)}</title>
<style>
  *{box-sizing:border-box}
  body{margin:0;padding:24px 16px 76px;background:#eef2f7;color:#111827;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;font-size:13px;line-height:1.55;-webkit-print-color-adjust:exact;print-color-adjust:exact}
  .page{max-width:940px;margin:0 auto;background:#fff;border-radius:16px;overflow:hidden;box-shadow:0 20px 55px rgba(15,23,42,.12);border:1px solid #dbe2ec}
  .mono{font-family:"Cascadia Mono",Consolas,monospace;font-variant-numeric:tabular-nums}
  .muted{color:#64748b}

  /* Carbon Studio Cover Header */
  .cover{background:linear-gradient(135deg,#070c16 0%,#0f1a2d 62%,#091621 100%);color:#f1f5f9;padding:26px 30px;display:flex;align-items:center;justify-content:space-between;gap:24px;border-bottom:3px solid #00d9ff}
  .brand-row{display:flex;align-items:center;gap:10px;margin-bottom:10px}
  .brand-name{font-weight:800;letter-spacing:.08em;font-size:14px}
  .brand-tag{font-family:"Cascadia Mono",Consolas,monospace;font-size:10px;font-weight:700;color:#00d9ff;background:rgba(0,217,255,.12);border:1px solid rgba(0,217,255,.35);padding:2px 7px;border-radius:5px}
  .cover h1{margin:0 0 8px;font-size:24px;letter-spacing:-.02em;line-height:1.25}
  .cover-meta{display:flex;flex-wrap:wrap;gap:8px 16px;font-size:12px;color:#cbd5e1}
  .cover-pill{display:inline-flex;padding:2px 9px;border-radius:99px;background:rgba(16,229,139,.14);border:1px solid rgba(16,229,139,.4);color:#6ee7b7;font-weight:600;font-size:11.5px}
  .score-box{position:relative;width:88px;height:88px;flex:none}
  .score-box svg{width:88px;height:88px;transform:rotate(-90deg)}
  .score-center{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;line-height:1.1}
  .score-num{font-family:"Cascadia Mono",Consolas,monospace;font-size:20px;font-weight:800;color:#fff}
  .score-sub{font-size:10px;color:#94a3b8;margin-top:2px}

  .body{padding:24px 30px 28px}
  h2{font-size:15px;font-weight:700;color:#0f172a;margin:22px 0 10px;padding-bottom:6px;border-bottom:2px solid #e2e8f0;display:flex;align-items:center;justify-content:space-between}
  h2 .sub{font-size:11.5px;font-weight:500;color:#64748b}

  /* Priority Banner */
  .priority{background:#fff8e6;border:1px solid #f5cf70;border-left:4px solid #e69d00;border-radius:10px;padding:11px 14px;margin-bottom:16px;font-size:13px;color:#5b3d00}
  .priority b{color:#3f2900}

  /* Posture Vector Diagram */
  .diagram-card{border-radius:12px;overflow:hidden;border:1px solid #1e293b;margin:14px 0 18px;break-inside:avoid}
  .diagram-head{display:flex;justify-content:space-between;align-items:center;padding:8px 14px;background:#0c1524;color:#cbd5e1;font-size:11.5px;font-weight:600;border-bottom:1px solid #1e293b}
  .posture-svg{display:block;width:100%;height:auto}

  /* 2x2 Metric Cards */
  .m-grid{display:grid;grid-template-columns:1fr 1fr;gap:12px;break-inside:avoid}
  .m-card{border:1px solid #dbe2ec;border-top:3px solid #00a8c7;border-radius:11px;padding:13px 14px;background:#fbfdff;break-inside:avoid}
  .m-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px}
  .m-title{font-size:12.5px;font-weight:650;color:#334155}
  .m-val-row{display:flex;align-items:baseline;justify-content:space-between;margin-bottom:6px}
  .m-val{font-family:"Cascadia Mono",Consolas,monospace;font-size:26px;font-weight:800;color:#0f172a}
  .m-range{font-family:"Cascadia Mono",Consolas,monospace;font-size:11.5px;color:#64748b}
  .rg-wrap{margin:4px 0 8px}
  .rg-track{position:relative;height:9px;border-radius:99px;background:#e2e8f0}
  .rg-near{position:absolute;top:0;bottom:0;border-radius:99px;background:rgba(245,180,39,.3)}
  .rg-zone{position:absolute;top:-1px;bottom:-1px;border-radius:99px;background:rgba(16,185,129,.42);border:1px solid #059669}
  .rg-dot{position:absolute;top:50%;width:13px;height:13px;border-radius:50%;transform:translate(-50%,-50%);border:2px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,.35)}
  .rg-ticks{display:flex;justify-content:space-between;font-family:"Cascadia Mono",Consolas,monospace;font-size:10px;color:#64748b;margin-top:4px}
  .m-adv{font-size:12px;background:#fff7e5;border:1px solid #f7d996;border-radius:7px;padding:6px 9px;color:#6e4200;margin-bottom:6px}
  .m-meta p{margin:2px 0;font-size:11px;color:#475569;line-height:1.45}

  /* Spec Grids */
  .spec-cols{display:grid;grid-template-columns:1fr 1fr;gap:14px;break-inside:avoid}
  .spec-card{border:1px solid #dbe2ec;border-radius:10px;padding:12px 14px;background:#f8fafc}
  .spec-card h3{margin:0 0 8px;font-size:12.5px;color:#0f172a;text-transform:uppercase;letter-spacing:.04em}
  .spec-row{display:flex;justify-content:space-between;gap:12px;padding:4px 0;border-bottom:1px dashed #e2e8f0;font-size:12px}
  .spec-row:last-child{border-bottom:none}
  .spec-row .k{color:#64748b}
  .spec-row .v{font-weight:600;color:#0f172a;text-align:right}

  /* Tables */
  table{border-collapse:collapse;width:100%;font-size:12px;margin-top:6px;border:1px solid #dbe2ec;border-radius:8px;overflow:hidden}
  th,td{padding:7px 9px;text-align:left;border-bottom:1px solid #e2e8f0}
  th{background:#f1f5f9;color:#334155;font-weight:650;font-size:11.5px}
  tr:nth-child(even) td{background:#fafcff}

  /* Status Pills */
  .pill{display:inline-flex;align-items:center;padding:2px 8px;border-radius:99px;font-size:11px;font-weight:700}
  .pill.ok{background:#dcfce7;color:#15803d}
  .pill.near{background:#fef3c7;color:#a16207}
  .pill.bad{background:#ffe4e6;color:#be123c}
  .pill.info{background:#e0f2fe;color:#0369a1}

  .note-box{margin-top:10px;padding:9px 12px;border-radius:8px;font-size:12px;background:#f8fafc;border-left:3px solid #38bdf8}
  .note-box.warn{background:#fff8eb;border-left-color:#f59e0b}
  .note-box.ok{background:#f0fdf4;border-left-color:#10b981}

  .footer{margin-top:22px;padding-top:12px;border-top:1px solid #e2e8f0;font-size:11px;color:#64748b;display:flex;justify-content:space-between;gap:16px;flex-wrap:wrap}
  .print-btn{position:fixed;right:20px;bottom:20px;padding:10px 18px;border-radius:99px;background:#0f172a;color:#fff;border:none;font-size:13px;font-weight:650;cursor:pointer;box-shadow:0 8px 24px rgba(0,0,0,.28)}
  .print-btn:hover{background:#009ec2}

  @media print{
    body{background:#fff;padding:0}
    .page{box-shadow:none;border:none;border-radius:0;max-width:none}
    .print-btn{display:none}
  }
  @media (max-width:720px){
    .cover{flex-direction:column;align-items:flex-start}
    .m-grid,.spec-cols{grid-template-columns:1fr}
  }
</style></head><body>
<div class="page">
  <header class="cover">
    <div>
      <div class="brand-row">
        <svg viewBox="0 0 32 32" width="26" height="26" fill="none"><rect x="1" y="1" width="30" height="30" rx="8" fill="#0B1220" stroke="#00D9FF" stroke-opacity=".5"/><circle cx="9.5" cy="21" r="4.5" stroke="#00D9FF" stroke-width="1.6"/><circle cx="22.5" cy="21" r="4.5" stroke="#00D9FF" stroke-width="1.6"/><path d="M9.5 21L15 13H21L22.5 21M15 13L16 21H9.5" stroke="#E8F8FF" stroke-width="1.6" stroke-linecap="round"/><circle cx="16" cy="21" r="1.8" fill="#F5B427"/></svg>
        <span class="brand-name">TT·BIKEFIT</span>
        <span class="brand-tag">PRO LAB REPORT</span>
      </div>
      <h1>${esc(meta.name || "骑行姿势生物力学评估")}</h1>
      <div class="cover-meta">
        <span class="cover-pill">${esc(fitTxt)}</span>
        <span class="mono">${gen.toLocaleString("zh-CN", { hour12: false })}</span>
        <span>近侧腿：${esc(meta.nearLeg === "left" ? "左侧" : meta.nearLeg === "right" ? "右侧" : "自动")}</span>
        <span class="mono">${esc(meta.video?.width ?? "?")}×${esc(meta.video?.height ?? "?")} · ${esc(meta.video?.fps ?? "?")}fps · ${analysis.frames.length} 帧</span>
      </div>
    </div>
    <div class="score-box">
      <svg viewBox="0 0 88 88">
        <circle cx="44" cy="44" r="${r}" fill="none" stroke="rgba(148,163,184,.25)" stroke-width="7"/>
        <circle cx="44" cy="44" r="${r}" fill="none" stroke="${ringCol}" stroke-width="7" stroke-linecap="round"
          stroke-dasharray="${circ.toFixed(2)}" stroke-dashoffset="${dashOff.toFixed(2)}"/>
      </svg>
      <div class="score-center">
        <span class="score-num">${score}%</span>
        <span class="score-sub">${okN}/${total} 达标</span>
      </div>
    </div>
  </header>

  <main class="body">
    ${overall ? `<div class="priority"><b>${esc(overall.title)}：</b>${esc(overall.text)}${firstFix?.advice ? `<br><b>优先单变量调整：</b>${esc(firstFix.advice)}` : ""}</div>` : ""}

    ${buildPostureSVG(meta, analysis)}

    <h2>核心关节角度评估 <span class="sub">基准：${esc(fitTxt)} · 有效完整圈 ${summary.nValid}/${summary.nCycles}</span></h2>
    <div class="m-grid">${metricCardsHtml}</div>

    ${otherHtml}

    ${(fgItems || setupItems) ? `<h2>车辆设定与骑行工况</h2><div class="spec-cols">
      ${fgItems ? `<div class="spec-card"><h3>车架与设定（Frame Geo）</h3>${fgItems}</div>` : ""}
      ${setupItems ? `<div class="spec-card"><h3>骑行工况与主观反馈</h3>${setupItems}</div>` : ""}
    </div>` : ""}

    <h2>跨圈统计汇总 <span class="sub">仅统计有效完整圈（共 ${summary.nValid} 圈）</span></h2>
    <table><thead><tr><th>指标</th><th>最大值中位数</th><th>最大值范围</th><th>最小值中位数</th><th>最小值范围</th></tr></thead><tbody>${sumRows}</tbody></table>

    <h2>每圈极值明细</h2>
    <table><thead><tr><th>圈</th><th>起(s)</th><th>止(s)</th><th>上止点</th><th>下止点</th><th>最大伸膝</th><th>膝内角最大</th><th>膝内角最小</th><th>髋角最小</th><th>躯干最小</th><th>完整度</th><th>状态</th></tr></thead>
    <tbody>${cycRows || '<tr><td colspan="12" style="text-align:center;color:#64748b">暂无可划分的完整周期</td></tr>'}</tbody></table>

    <footer class="footer">
      <div>${esc(DISCLAIMER)}</div>
      <div class="mono">TT·BIKEFIT PRO LAB · 100% 本地离线生成</div>
    </footer>
  </main>
</div>
<button class="print-btn" onclick="window.print()">🖨 打印 / 保存为 PDF</button>
</body></html>`;
}
