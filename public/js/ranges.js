// 参考范围表 —— 想改数字或改建议措辞，只改这个文件就行，其他代码不用动。改完刷新页面即生效。
//
// 测量口径（全部是画面里的二维投影角度，单位：度）：
//   膝内角  髋–膝–踝的夹角，取踩踏一圈里最大的那一帧（腿最伸，大约在曲柄最低点）
//   髋角    肩–髋–膝的夹角，取一圈里最小的那一帧（髋部最闭合，大约在曲柄最高点）
//   躯干角  肩–髋连线与水平线的夹角（越小越趴）
//   肘角    肩–肘–腕的夹角（越小手肘越弯）
//
// 数字来源：综合几家公开的 bike fit 参考资料（Pedalyze、BikeFittr、Retül/Phil Burt、BikeFit LAB）
// 取常用区间。这是「起点」，不是「标准答案」；同一套数换到别的软件不一定对得上。
// 每条 advice 都是「先动一个变量、10mm 一步」的方向性提示，不是诊断。

export const DISCIPLINES = {
  road: {
    label: "大组（公路车）",
    hint: "手放在手变/上把，正常公路骑行姿势",
    styles: {
      comfort: {
        label: "舒适",
        note: "坐得比较直，脖子腰最省力，适合长途 / 新手。",
        ranges: {
          kneeInterior: [140, 150],
          hipAngle: [55, 70],
          torsoIncline: [45, 55],
          elbowAngle: [155, 170],
        },
      },
      neutral: {
        label: "中立",
        note: "最常见的公路姿势，省力和效率兼顾。",
        ranges: {
          kneeInterior: [140, 152],
          hipAngle: [45, 60],
          torsoIncline: [40, 50],
          elbowAngle: [150, 165],
        },
      },
      aggressive: {
        label: "激进",
        note: "更趴、更气动，更像比赛姿势；对柔韧性要求高。",
        ranges: {
          kneeInterior: [145, 155],
          hipAngle: [35, 50],
          torsoIncline: [30, 40],
          elbowAngle: [145, 160],
        },
      },
    },
  },
  tt: {
    label: "TT / 铁三（休息把）",
    hint: "手肘架在休息把肘托上、上身前倾。",
    styles: {
      comfort: {
        label: "舒适",
        note: "长途铁三 / 第一次用休息把，上身不用压太低。",
        ranges: {
          kneeInterior: [145, 155],
          hipAngle: [45, 60],
          torsoIncline: [20, 30],
          elbowAngle: [95, 115],
        },
      },
      neutral: {
        label: "中立",
        note: "常见的 TT / 铁三姿势。",
        ranges: {
          kneeInterior: [145, 155],
          hipAngle: [40, 50],
          torsoIncline: [15, 25],
          elbowAngle: [85, 105],
        },
      },
      aggressive: {
        label: "激进",
        note: "压得很低，风阻最小，但颈肩腰压力大、容易憋气。",
        ranges: {
          kneeInterior: [145, 155],
          hipAngle: [35, 45],
          torsoIncline: [10, 18],
          elbowAngle: [80, 95],
        },
      },
    },
  },
};

// 要评判的指标：用哪个极值（pick）来判断
//   kneeInterior 取 max（最伸），其余取 min（最闭合 / 最趴 / 最弯）
export const JUDGED = [
  { key: "kneeInterior", pick: "max", stat: "最伸时" },
  { key: "hipAngle", pick: "min", stat: "最闭合时" },
  { key: "torsoIncline", pick: "min", stat: "最趴时" },
  { key: "elbowAngle", pick: "min", stat: "最弯时" },
];

// 建议文案：direction = "low"（比参考范围低）| "high"（比参考范围高）
export const ADVICE = {
  kneeInterior: {
    low: "座垫可能偏低（腿伸得不够）。先只把座垫升高 5mm，其他都不动，同条件重拍。",
    high: "座垫可能偏高（腿伸得太直，容易晃屁股）。先只把座垫降低 5mm，其他都不动，同条件重拍。",
  },
  hipAngle: {
    low: "髋部挤得太紧（大腿顶肚子，呼吸也受影响）。先把把垫/肘托垫高 10mm，其他不动再拍；TT 也可以把肘托往前挪一点点。",
    high: "髋部比较开、上身偏直。想往这一档更趴一点：把垫/肘托降 10mm，或前伸加 10mm（一次只改一样）。",
  },
  torsoIncline: {
    low: "上身比这一档更趴。想回到这一档：把垫/肘托升高 10–20mm，或前伸缩短 10mm。",
    high: "上身比这一档更直。想更趴：把垫/肘托降低 10–20mm，或前伸加 10mm。",
  },
  elbowAngle: {
    low: "手肘太弯（把位/肘托离身体偏近）。可以试前伸 +10mm（把立加长或肘托往前）。",
    high: "手臂太直，肩膀容易累、路感也硬。试前伸 −10mm（把立短一点 / 肘托往后），或把把位抬一点。",
  },
};

export function getRange(discipline, style, metricKey) {
  const d = DISCIPLINES[discipline] || DISCIPLINES.road;
  const s = d.styles[style] || d.styles.neutral;
  return s.ranges[metricKey] || null;
}

export function disciplineLabel(discipline) {
  return (DISCIPLINES[discipline] || DISCIPLINES.road).label;
}

export function styleLabel(discipline, style) {
  const d = DISCIPLINES[discipline] || DISCIPLINES.road;
  return (d.styles[style] || d.styles.neutral).label;
}

// 旧版存的是 segmentType（flatbar / aero / transition），没有新版字段时兜底转换一下
export function fitSettings(meta) {
  if (!meta) return { discipline: "road", style: "neutral" };
  const discipline = DISCIPLINES[meta.discipline] ? meta.discipline : (meta.segmentType === "aero" ? "tt" : "road");
  const style = DISCIPLINES[discipline].styles[meta.style] ? meta.style : "neutral";
  return { discipline, style };
}
