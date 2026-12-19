// 纯计算模块：关键点角度、分圈、跨圈统计、结论生成（无界面依赖，可单测）
import { JUDGED, ADVICE, getRange, disciplineLabel, styleLabel } from "./ranges.js";

export const POINT_KEYS = ["shoulder", "elbow", "wrist", "hip", "knee", "ankle", "heel", "ball", "pedal"];
export const POINT_LABELS = {
  shoulder: "肩",
  elbow: "肘",
  wrist: "腕",
  hip: "髋",
  knee: "膝",
  ankle: "踝",
  heel: "鞋跟",
  ball: "前掌",
  pedal: "脚踏轴",
};

// MediaPipe PoseLandmarker 33 点里两侧的索引
export const SIDE_MAP = {
  left: { shoulder: 11, elbow: 13, wrist: 15, hip: 23, knee: 25, ankle: 27, heel: 29, ball: 31 },
  right: { shoulder: 12, elbow: 14, wrist: 16, hip: 24, knee: 26, ankle: 28, heel: 30, ball: 32 },
};

// 指标定义：名称、单位、说明
export const METRICS = {
  kneeInterior: { label: "膝内角", note: "髋–膝–踝", better: "max" },
  kneeFlexion: { label: "膝屈曲角", note: "180° − 膝内角", better: "max" },
  hipAngle: { label: "髋角", note: "肩–髋–膝", better: "min" },
  elbowAngle: { label: "肘角", note: "肩–肘–腕", better: "min" },
  torsoIncline: { label: "躯干倾角", note: "相对水平线", better: "min" },
  forearmIncline: { label: "前臂倾角", note: "相对水平线", better: "min" },
};
export const METRIC_KEYS = Object.keys(METRICS);

const toPx = (p, W, H) => ({ x: p.x * W, y: p.y * H });

export function angleDeg(a, b, c) {
  const v1x = a.x - b.x, v1y = a.y - b.y;
  const v2x = c.x - b.x, v2y = c.y - b.y;
  const m1 = Math.hypot(v1x, v1y), m2 = Math.hypot(v2x, v2y);
  if (!m1 || !m2) return null;
  let cos = (v1x * v2x + v1y * v2y) / (m1 * m2);
  cos = Math.max(-1, Math.min(1, cos));
  return (Math.acos(cos) * 180) / Math.PI;
}

export function inclineDeg(a, b) {
  const dx = Math.abs(b.x - a.x), dy = Math.abs(b.y - a.y);
  if (dx === 0 && dy === 0) return null;
  return (Math.atan2(dy, dx) * 180) / Math.PI;
}

/** 单帧指标：pts 是像素坐标 {key:{x,y}}；缺任一点则对应指标为 null */
export function frameMetrics(pts) {
  const g = (k) => pts[k] || null;
  const hip = g("hip"), knee = g("knee"), ankle = g("ankle"), shoulder = g("shoulder"),
    elbow = g("elbow"), wrist = g("wrist");
  const out = { kneeInterior: null, kneeFlexion: null, hipAngle: null, elbowAngle: null, torsoIncline: null, forearmIncline: null };
  if (hip && knee && ankle) {
    out.kneeInterior = angleDeg(hip, knee, ankle);
    if (out.kneeInterior != null) out.kneeFlexion = 180 - out.kneeInterior;
  }
  if (shoulder && hip && knee) out.hipAngle = angleDeg(shoulder, hip, knee);
  if (shoulder && elbow && wrist) out.elbowAngle = angleDeg(shoulder, elbow, wrist);
  if (shoulder && hip) out.torsoIncline = inclineDeg(hip, shoulder);
  if (elbow && wrist) out.forearmIncline = inclineDeg(elbow, wrist);
  return out;
}

function median(arr) {
  const a = arr.filter((v) => v != null && isFinite(v)).sort((x, y) => x - y);
  if (!a.length) return null;
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}
export { median };

function isPointPresent(p) {
  return !!(p && p.valid && isFinite(p.x) && isFinite(p.y));
}
/** 点为"干净"：存在且不是插值 */
export function isCleanPoint(p) {
  return isPointPresent(p) && p.source !== "interp";
}

/** 对缺失点做线性时间插值（只在前后都有有效点时补），来源标记为 interp */
export function interpolateMissing(frames) {
  const missCount = {};
  for (const k of POINT_KEYS) missCount[k] = 0;
  for (const k of POINT_KEYS) {
    // 找出有效帧下标
    const validIdx = [];
    frames.forEach((f, i) => { if (isPointPresent(f.pts?.[k])) validIdx.push(i); });
    for (let i = 0; i < frames.length; i++) {
      if (isPointPresent(frames[i].pts?.[k])) continue;
      missCount[k]++;
      // 找前后最近的有效帧
      const prev = validIdx.filter((v) => v < i).pop();
      const next = validIdx.find((v) => v > i);
      if (prev == null || next == null) continue; // 边缘缺失：不补
      const pa = frames[prev].pts[k], pb = frames[next].pts[k];
      const ta = frames[prev].t, tb = frames[next].t, ti = frames[i].t;
      const u = tb === ta ? 0 : (ti - ta) / (tb - ta);
      frames[i].pts = frames[i].pts || {};
      frames[i].pts[k] = {
        x: pa.x + (pb.x - pa.x) * u,
        y: pa.y + (pb.y - pa.y) * u,
        conf: 0,
        valid: true,
        source: "interp",
      };
    }
  }
  return missCount;
}

/** 逐帧预处理（不改原数组）：返回带像素坐标的 pts 与指标 */
export function buildFrameData(frames, W, H) {
  frames.forEach((f) => {
    f.pts = f.pts || {};
    for (const k of POINT_KEYS) {
      if (!f.pts[k]) f.pts[k] = { x: NaN, y: NaN, valid: false, source: "missing", conf: 0 };
    }
  });
  interpolateMissing(frames);
  const data = frames.map((f, i) => {
    const px = {};
    for (const k of POINT_KEYS) if (isPointPresent(f.pts[k])) px[k] = toPx(f.pts[k], W, H);
    const m = frameMetrics(px);
    const clean =
      POINT_KEYS.every((k) => f.pts[k] && f.pts[k].valid) &&
      POINT_KEYS.every((k) => f.pts[k].source !== "interp");
    // 对指标"可用"：它所需的点都有效
    const need = {
      kneeInterior: ["hip", "knee", "ankle"],
      kneeFlexion: ["hip", "knee", "ankle"],
      hipAngle: ["shoulder", "hip", "knee"],
      elbowAngle: ["shoulder", "elbow", "wrist"],
      torsoIncline: ["shoulder", "hip"],
      forearmIncline: ["elbow", "wrist"],
    };
    const usable = {};
    const cleanMetric = {};
    for (const mk of METRIC_KEYS) {
      usable[mk] = need[mk].every((k) => f.pts[k]?.valid) && m[mk] != null;
      cleanMetric[mk] = need[mk].every((k) => isCleanPoint(f.pts[k])) && m[mk] != null;
    }
    return { i, t: f.t, px, m, clean, usable, cleanMetric };
  });
  return data;
}

/** 分圈：踏板相位相对五通。返回 {ok, reason?, phase[], cum[], cycles[]} */
export function findCycles(frames, data, bbPx) {
  const n = frames.length;
  if (!bbPx) return { ok: false, reason: "还没设五通位置（在画面里点一下五通）。", cycles: [], phase: new Array(n).fill(null) };
  // 用像素坐标算相位（踏板相对五通的角度）
  const ph = new Array(n).fill(null);
  for (let i = 0; i < n; i++) {
    const p = data[i].px.pedal;
    if (p && isPointPresent(frames[i].pts.pedal)) {
      ph[i] = Math.atan2(p.y - bbPx.y, p.x - bbPx.x);
    }
  }
  const validIdx = [];
  for (let i = 0; i < n; i++) if (ph[i] != null) validIdx.push(i);
  if (validIdx.length < 10) return { ok: false, reason: "脚踏轴点太少，分不了圈", cycles: [], phase: ph };

  // 按时间连续性分段（帧间隔 > 0.25s 视为断档：掉帧/停机/遮挡，相位不能跨断档继续推）
  const GAP = 0.25;
  const segs = [];
  let seg = [validIdx[0]];
  for (let j = 1; j < validIdx.length; j++) {
    const a = validIdx[j - 1], b = validIdx[j];
    if (frames[b].t - frames[a].t > GAP) { segs.push(seg); seg = []; }
    seg.push(b);
  }
  segs.push(seg);

  const cum = new Array(n).fill(null);
  const target = -Math.PI / 2; // 上止点 = 脚踏轴在五通正上方
  const cycles = [];
  let direction = 1;

  for (const segIdx of segs) {
    if (segIdx.length < 6) { for (const i of segIdx) cum[i] = ph[i]; continue; }
    // unwrap（cum 是该段内连续化后的踏板相位，弧度）
    let acc = ph[segIdx[0]];
    cum[segIdx[0]] = acc;
    for (let j = 1; j < segIdx.length; j++) {
      const a = ph[segIdx[j - 1]], b = ph[segIdx[j]];
      let d = b - a;
      while (d > Math.PI) d -= 2 * Math.PI;
      while (d <= -Math.PI) d += 2 * Math.PI;
      acc += d;
      cum[segIdx[j]] = acc;
    }
    direction = Math.sign(acc - ph[segIdx[0]]) || 1; // 屏幕坐标下：+1 = 顺时针
    // 找每次越过上止点（q 越过整数）的帧下标
    const q = segIdx.map((i) => ((cum[i] - target) * direction) / (2 * Math.PI));
    const bounds = [];
    const EPS = 1e-9;
    let nextN = Math.ceil(q[0] - EPS);
    for (let j = 0; j < q.length; j++) {
      while (q[j] >= nextN - EPS) {
        if (bounds[bounds.length - 1] !== segIdx[j]) bounds.push(segIdx[j]);
        nextN++;
      }
    }
    if (bounds.length < 2) continue;

    for (let b = 0; b < bounds.length - 1; b++) {
      const s = bounds[b], e = bounds[b + 1];
      const idxs = [];
      for (let i = s; i <= e; i++) idxs.push(i);
      if (idxs.length < 4) continue; // 太短的圈不要
      // 下止点：圈内脚踏轴最低（y 最大）
      let bdcIdx = null, bdcY = -Infinity;
      for (const i of idxs) {
        const p = data[i].px.pedal;
        if (p && ph[i] != null && p.y > bdcY) { bdcY = p.y; bdcIdx = i; }
      }
      // 最大伸膝：圈内膝内角最大
      let maxKneeIdx = null, maxKnee = -Infinity;
      for (const i of idxs) {
        const v = data[i].m.kneeInterior;
        if (v != null && v > maxKnee) { maxKnee = v; maxKneeIdx = i; }
      }
      // 每指标极值
      const extremes = {};
      for (const mk of METRIC_KEYS) {
        let hi = -Infinity, hiIdx = null, lo = Infinity, loIdx = null;
        for (const i of idxs) {
          const v = data[i].m[mk];
          if (v == null) continue;
          if (v > hi) { hi = v; hiIdx = i; }
          if (v < lo) { lo = v; loIdx = i; }
        }
        extremes[mk] = {
          max: hiIdx == null ? null : hi, maxIdx: hiIdx, maxClean: hiIdx == null ? false : data[hiIdx].cleanMetric[mk],
          min: loIdx == null ? null : lo, minIdx: loIdx, minClean: loIdx == null ? false : data[loIdx].cleanMetric[mk],
        };
      }
      const cleanFrames = idxs.filter((i) => data[i].clean).length;
      const coverage = cleanFrames / idxs.length;
      // 关键帧可信度
      const keyClean =
        (bdcIdx == null ? false : data[bdcIdx].clean) &&
        (maxKneeIdx == null ? false : data[maxKneeIdx].cleanMetric.kneeInterior) &&
        data[s].clean;
      const valid = coverage >= 0.9 && keyClean;
      cycles.push({
        startIdx: s, endIdx: e,
        tStart: frames[s].t, tEnd: frames[e].t,
        tdcIdx: s, bdcIdx, maxKneeIdx,
        extremes, coverage, valid,
        nFrames: idxs.length,
        duration: frames[e].t - frames[s].t,
      });
    }
  }
  if (!cycles.length) return { ok: false, reason: "没找到完整的圈", cycles: [], phase: ph, cum };
  return { ok: true, cycles, phase: ph, cum, direction };
}

/** 跨圈汇总：只统计有效圈 */
export function summarize(cycles) {
  const valid = cycles.filter((c) => c.valid);
  const summary = { nCycles: cycles.length, nValid: valid.length, metrics: {} };
  for (const mk of METRIC_KEYS) {
    const maxVals = [], minVals = [], maxClean = [], minClean = [];
    for (const c of valid) {
      const ex = c.extremes[mk];
      // 插值帧不能独立支撑极值结论：极值帧不干净的，不进入跨圈统计
      if (ex.max != null && ex.maxClean) { maxVals.push(ex.max); maxClean.push(true); }
      if (ex.min != null && ex.minClean) { minVals.push(ex.min); minClean.push(true); }
    }
    const pack = (vals) => {
      if (!vals.length) return null;
      return { median: median(vals), lo: Math.min(...vals), hi: Math.max(...vals), n: vals.length };
    };
    summary.metrics[mk] = {
      max: pack(maxVals),
      min: pack(minVals),
      maxAllClean: maxClean.every(Boolean),
      minAllClean: minClean.every(Boolean),
    };
  }
  return summary;
}

/** 可核验片段：连续"干净"帧段（>= 3 帧） */
export function cleanClips(data) {
  const out = [];
  let s = null;
  for (let i = 0; i < data.length; i++) {
    if (data[i].clean) { if (s == null) s = i; }
    else { if (s != null && i - s >= 3) out.push({ startIdx: s, endIdx: i - 1 }); s = null; }
  }
  if (s != null && data.length - s >= 3) out.push({ startIdx: s, endIdx: data.length - 1 });
  return out;
}

/** 重复性评级：用每圈某个指标最大值的极差 */
export function repeatability(cycles, mk) {
  const valid = cycles.filter((c) => c.valid);
  if (valid.length < 2) return null;
  const vals = valid.map((c) => c.extremes[mk].max).filter((v) => v != null);
  if (vals.length < 2) return null;
  const range = Math.max(...vals) - Math.min(...vals);
  const level = range <= 3 ? "高" : range <= 6 ? "中" : "低";
  return { range, level };
}

export const DISCLAIMER =
  "本报告基于单侧二维视频投影，角度为画面平面内的投影值；不能推断左右对称性、真实风阻或伤病诊断；缺少标定时不输出毫米级调整量。";

// ---------- 结论生成 ----------

const RETEST_HINT = {
  kneeInterior: "想验证膝角：只改座垫高度这一个变量（前后、把垫都不动），同一机位、同一功率和踏频重拍，再跑一遍同样的流程对比。",
  kneeFlexion: "想验证屈膝：只改座垫高度这一个变量，其他不动，同条件重拍。",
  hipAngle: "想验证髋角：只改把垫高度（或只改把垫前伸，二选一），其他不动，同条件重拍。",
  elbowAngle: "想验证肘角：只改把垫高度或肘托位置之一，其他不动，同条件重拍。",
  torsoIncline: "想验证躯干倾角：只改把垫高度这一个变量，其他不动，同条件重拍。",
  forearmIncline: "想验证前臂倾角：只改肘托角度或腕托角度之一，其他不动，同条件重拍。",
};

const fmt = (v) => (v == null ? "—" : v.toFixed(1));
const fmtT = (t) => (t == null ? "—" : t.toFixed(3) + "s");

/** 把一个值和参考范围比：返回 {status: "ok"|"near"|"out", delta, direction} */
export function judgeValue(value, range) {
  if (value == null || !isFinite(value) || !range) return null;
  const [lo, hi] = range;
  const margin = Math.max(2, (hi - lo) * 0.25); // 擦边带：超出范围但幅度不大
  if (value >= lo && value <= hi) return { status: "ok", delta: 0, direction: null };
  if (value < lo) {
    const delta = value - lo;
    return { status: Math.abs(delta) <= margin ? "near" : "out", delta, direction: "low" };
  }
  const delta = value - hi;
  return { status: delta <= margin ? "near" : "out", delta, direction: "high" };
}

export function statusText(j) {
  if (!j) return "";
  if (j.status === "ok") return "在范围内";
  const word = j.direction === "low" ? "偏低" : "偏高";
  const d = Math.abs(j.delta).toFixed(1);
  return j.status === "near" ? `擦边${word} ${d}°` : `${word} ${d}°`;
}

const LEVEL_OF_STATUS = { ok: "ok", near: "near", out: "bad" };

export function generateFindings(ctx) {
  const { frames, data, cyclesRes, summary, clips, settings } = ctx;
  const out = [];
  const validCycles = (cyclesRes.cycles || []).filter((c) => c.valid);
  const st = settings || { discipline: "road", style: "neutral" };
  const dLabel = disciplineLabel(st.discipline);
  const sLabel = styleLabel(st.discipline, st.style);
  const disclaimer = {
    id: "disclaimer", level: "info",
    title: "使用边界",
    text: DISCLAIMER,
    frameIdx: null, evidence: "", doubt: "", retest: "",
  };

  if (!cyclesRes.ok) {
    out.push({
      id: "no-cycles", level: "warn",
      title: "还没分出完整的圈",
      text: cyclesRes.reason || "缺少分圈所需的信息。",
      frameIdx: null,
      evidence: "分圈要用到「脚踏轴」点和「五通」位置。",
      doubt: "要么五通没设，要么脚踏轴点不够，要么视频太短没转满一圈。",
      retest: "在画面上点一下五通位置；检查脚踏轴点是否落在踏板上；必要时手动补几个脚踏轴点。重拍时确保整条腿和踏板全程在画面内。",
    });
    out.push(disclaimer);
    return out;
  }

  if (validCycles.length < 3) {
    out.push({
      id: "few-cycles", level: "warn",
      title: `有效完整圈只有 ${validCycles.length} 圈（少于 3 圈）`,
      text: "有效完整圈不足 3 圈时，只列可核验片段，不对照参考范围下判断。",
      frameIdx: clips.length ? clips[0].startIdx : (cyclesRes.cycles[0]?.startIdx ?? null),
      evidence: clips.length
        ? `可核验片段共 ${clips.length} 段：` + clips.slice(0, 12).map((c) => `${fmtT(frames[c.startIdx].t)} – ${fmtT(frames[c.endIdx].t)}`).join("；") + (clips.length > 12 ? " …" : "") + "。这些帧的关键点都完整可见。"
        : "没有连续 3 帧以上全部关键点干净的片段。",
      doubt: `共找到 ${cyclesRes.cycles.length} 圈，其中只有 ${validCycles.length} 圈关键帧完整、无插值。`,
      retest: "补拍：固定正侧机位、完整拍到肩肘髋膝踝和鞋、避免逆光；保证至少连续踩 4 圈以上。",
    });
    out.push(disclaimer);
    return out;
  }

  // ---- 逐项对照参考范围 ----
  const judgedItems = [];
  for (const j of JUDGED) {
    const mk = j.key;
    const meta = METRICS[mk];
    const s = summary.metrics[mk];
    if (!s) continue;
    const key = j.pick;
    const keyS = s[key];
    if (!keyS) continue;
    const v = keyS.median;
    const range = getRange(st.discipline, st.style, mk);
    const jv = judgeValue(v, range);

    // 代表帧：离中位数最近的有效圈极值帧
    let repIdx = null;
    for (const c of validCycles) {
      const ex = c.extremes[mk][key];
      if (ex != null && (repIdx == null || Math.abs(ex - v) < Math.abs(repIdx.v - v))) {
        repIdx = { idx: c.extremes[mk][key + "Idx"], v: ex };
      }
    }
    const doubts = [];
    if (keyS.hi - keyS.lo > 6) doubts.push(`跨圈极差 ${fmt(keyS.hi - keyS.lo)}°，各圈之间波动大，动作重复性偏低`);
    if (!s.maxAllClean || !s.minAllClean) doubts.push("有圈的极值帧来自插值帧（关键点被遮挡后补的），不能单独支撑这个极值结论");
    const lowCoverage = validCycles.filter((c) => c.coverage < 1).length;
    if (lowCoverage) doubts.push(`有 ${lowCoverage} 个有效圈里存在插值帧（覆盖率 90% 以上但非 100%）`);

    judgedItems.push({
      id: "metric-" + mk, metric: mk,
      level: jv ? LEVEL_OF_STATUS[jv.status] : "info",
      title: `${meta.label}（${j.stat}）`,
      valueText: fmt(v) + "°",
      statusText: range ? statusText(jv) : "",
      rangeText: range ? `参考 ${range[0]}–${range[1]}°（${dLabel} · ${sLabel}）` : "这个指标暂不设参考范围",
      advice: jv && jv.status !== "ok" && jv.direction ? (ADVICE[mk]?.[jv.direction] || "") : "",
      evidence: `依据：${keyS.n} 个有效圈；代表帧 #${repIdx?.idx ?? "—"}（t=${repIdx ? fmtT(frames[repIdx.idx]?.t) : "—"}），该帧 ${meta.label}=${fmt(repIdx?.v)}°。`,
      doubt: doubts.length ? "疑点：" + doubts.join("；") : "疑点：未发现明显异常。",
      retest: RETEST_HINT[mk],
      frameIdx: repIdx?.idx ?? null,
    });
  }

  // ---- 总评 ----
  const okN = judgedItems.filter((x) => x.level === "ok").length;
  const nearN = judgedItems.filter((x) => x.level === "near").length;
  const badN = judgedItems.filter((x) => x.level === "bad").length;
  const total = judgedItems.length;
  const firstFix = judgedItems.find((x) => x.level === "bad") || judgedItems.find((x) => x.level === "near");
  const overallLevel = badN ? "bad" : nearN ? "near" : "ok";
  let overallText;
  if (!total) overallText = "没有可对照参考范围的指标。";
  else if (!badN && !nearN) overallText = `${total} 项都在「${dLabel} · ${sLabel}」的常用范围里，没有明显需要调的地方。`;
  else {
    const names = judgedItems.filter((x) => x.level !== "ok").map((x) => `${METRICS[x.metric].label}${x.statusText}`).join("、");
    overallText = `${total} 项里 ${okN} 项在范围内；${names}。`;
    if (firstFix?.advice) overallText += ` 如果只想先动一样：${firstFix.advice}`;
  }
  out.push({
    id: "overall", level: overallLevel,
    title: badN || nearN
      ? `总评：${okN} 项在范围内${badN ? `，${badN} 项偏离` : ""}${nearN ? `，${nearN} 项擦边` : ""}`
      : `总评：${total} 项都在范围内`,
    text: overallText,
    frameIdx: firstFix?.frameIdx ?? null,
  });

  out.push(...judgedItems);

  // 重复性总评
  const rep = repeatability(cyclesRes.cycles, "kneeInterior");
  if (rep) {
    out.push({
      id: "repeatability", level: rep.level === "低" ? "warn" : "ok",
      title: `动作重复性：${rep.level}（最大伸膝角跨圈波动 ${fmt(rep.range)}°）`,
      text: "用各有效圈「最大伸膝帧」的膝内角差异来衡量动作是否重复。",
      frameIdx: validCycles[0]?.maxKneeIdx ?? null,
      evidence: `依据：${validCycles.length} 个有效圈。`,
      doubt: rep.level === "低" ? "疑点：波动偏大，可能是踏频变了、身体在晃、或镜头没固定。" : "疑点：—",
      retest: "保持同样机位、同样功率和踏频再拍一条，看两条的跨圈波动是否都小。",
    });
  }

  out.push(disclaimer);
  return out;
}
