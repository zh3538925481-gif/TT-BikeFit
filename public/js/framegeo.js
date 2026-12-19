// 读 frame-geo（桌面\frame-geo）导出的 Frame-Geo.json，把车设翻成人能看懂的文字。
// 只做"记录 + 展示"，不参与角度判定。字段缺了就跳过，不报错。
import { FG_LIB, FG_BARS } from "./framegeo-lib.js";

const isNum = (v) => typeof v === "number" && isFinite(v);

export function parseFrameGeo(json) {
  const build = json && typeof json === "object" ? json.build : null;
  if (!build || typeof build !== "object") throw new Error("这不是 Frame Geo 的工程文件（里面没有 build）");
  const lib = FG_LIB.find((m) => m.id === build.modelId);
  const idx = Number.isInteger(build.sizeIdx) ? build.sizeIdx : -1;
  const size = lib && idx >= 0 && Array.isArray(lib.sizes) ? lib.sizes[idx] : undefined;
  const stack = lib && idx >= 0 && Array.isArray(lib.stack) ? lib.stack[idx] : undefined;
  const reach = lib && idx >= 0 && Array.isArray(lib.reach) ? lib.reach[idx] : undefined;
  const bar = FG_BARS.find((b) => b.id === build.barId);
  return {
    modelId: build.modelId ?? null,
    modelName: lib ? lib.name : (build.modelId ?? "未知车型"),
    size: size ?? null,
    stack: isNum(stack) ? stack : null,
    reach: isNum(reach) ? reach : null,
    saddleH: isNum(build.saddleH) ? build.saddleH : null,
    setback: isNum(build.setback) ? build.setback : null,
    spacer: isNum(build.spacer) ? build.spacer : null,
    cover: isNum(build.cover) ? build.cover : null,
    stemLen: isNum(build.stemLen) ? build.stemLen : null,
    stemAng: isNum(build.stemAng) ? build.stemAng : null,
    barId: build.barId ?? null,
    barName: bar ? bar.name : (build.barId ?? ""),
    barReach: isNum(build.reach) ? build.reach : null,
    barDrop: isNum(build.drop) ? build.drop : null,
    hbWidth: isNum(build.hbWidth) ? build.hbWidth : null,
    tire: isNum(build.tire) ? build.tire : null,
    importedAt: Date.now(),
  };
}

// 拼成 [标签, 值] 列表，界面和报告共用
export function frameGeoLines(fg) {
  if (!fg) return [];
  const out = [];
  out.push(["车型", `${fg.modelName || "—"}${fg.size != null ? ` · 尺码 ${fg.size}` : ""}`]);
  if (fg.stack != null || fg.reach != null) {
    out.push(["车架几何", `Stack ${fg.stack ?? "—"} / Reach ${fg.reach ?? "—"} mm`]);
  }
  if (fg.saddleH != null || fg.setback != null) {
    out.push(["坐高 / 坐垫后移", `${fg.saddleH ?? "—"} / ${fg.setback ?? "—"} mm`]);
  }
  if (fg.spacer != null || fg.stemLen != null || fg.stemAng != null) {
    out.push(["垫圈 + 上盖", `${fg.spacer ?? "—"} + ${fg.cover ?? "—"} mm`]);
    out.push(["把立", `${fg.stemLen ?? "—"} mm / ${fg.stemAng ?? "—"}°`]);
  }
  if (fg.barName) {
    let s = fg.barName;
    if (fg.barReach != null || fg.barDrop != null) s += `（Reach ${fg.barReach ?? "—"} / Drop ${fg.barDrop ?? "—"}）`;
    if (fg.hbWidth) s += ` · 把宽 ${fg.hbWidth}`;
    out.push(["弯把", s]);
  }
  if (fg.tire != null) out.push(["胎宽", `${fg.tire} mm`]);
  return out;
}
