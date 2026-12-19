// 从 frame-geo/index.html 里把车型库和把组库抽出来，生成 TT-BikeFit 用的翻译表
import { readFileSync, writeFileSync } from "node:fs";

const src = readFileSync("C:/Users/zh123/Desktop/frame-geo/index.html", "utf8");
const libStart = src.indexOf("const LIB = ");
const barsStart = src.indexOf("const BARS = ");
if (libStart < 0 || barsStart < 0) throw new Error("找不到 LIB / BARS");

const libText = src.slice(libStart + "const LIB = ".length, barsStart).trim().replace(/;\s*$/, "");
const barsEnd = src.indexOf("];", barsStart);
const barsText = src.slice(barsStart + "const BARS = ".length, barsEnd + 2).trim().replace(/;\s*$/, "");

const LIB = new Function("return " + libText)();
const BARS = new Function("return " + barsText)();

const slimLib = LIB.map((m) => ({
  id: m.id, name: m.name, sizes: m.sizes, stack: m.stack, reach: m.reach,
  stAng: m.stAng, htAng: m.htAng, wb: m.wb, so: m.so,
}));
const slimBars = BARS.map((b) => ({ id: b.id, name: b.name, type: b.type, reach: b.reach, drop: b.drop, ang: b.ang }));

const out = `// 从 frame-geo (5.2) 的车型库 / 把组库自动抽出：只用来把 Frame-Geo.json 里的 id 翻成人能看懂的名字和数字。
// frame-geo 改版后如果对不上，跑一次 TT-BikeFit/_gen_fg_lib.js 重新生成即可；对不上也不会报错，会照原样显示 id。
export const FG_LIB = ${JSON.stringify(slimLib)};
export const FG_BARS = ${JSON.stringify(slimBars)};
`;
writeFileSync("C:/Users/zh123/Desktop/TT-BikeFit/public/js/framegeo-lib.js", out);
console.log("车型:", slimLib.length, "把组:", slimBars.length);
console.log(slimLib.map((m) => m.id + ":" + m.name + "(" + m.sizes.length + ")").join(" | "));
console.log(slimBars.map((b) => b.id + ":" + b.name).join(" | "));
