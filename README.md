# TT-BikeFit · 骑行姿势侧面视频分析

拖进一段侧面骑行视频，自动认出骨架、算角度，对照参考范围告诉你——**现在在不在常用范围里、偏了先动哪一样**。

- 大组（公路车）和 TT / 铁三（休息把）两套标准，各分 舒适 / 中立 / 激进 三档
- 全部在你自己电脑上跑：不联网、不上传，视频和分析结果只存在 `data/` 里
- 用到的模型（MediaPipe Pose Landmarker）随程序一起放在本地，断网也能用

---

## 在线版（手机 / 别人的电脑直接打开）

👉 https://zh3538925481-gif.github.io/TT-BikeFit/

- 不用装任何东西，手机浏览器（iPhone iOS 15+ / 新版 Chrome）打开就能用
- 视频和记录存在**当前设备浏览器的本地存储（IndexedDB）**里，不上传服务器；换设备、清浏览器数据就看不到了，重要记录请用「导出交付报告」保存
- 首次打开要下载识别模型（约 6–30MB，看所选模型），之后浏览器会自己缓存；模型和识别引擎优先走 jsDelivr（GitHub 仓库镜像，国内一般能直连），不通时自动回退 GitHub 原站
- 手机默认用轻量模型 lite（5.7MB）；heavy 模型 30MB 超过 jsDelivr 单文件 20MB 限制，仓库里拆成了 `.task.part1` / `.task.part2` 两片给镜像用，前端下完自动拼接，镜像不行再回退原站
- 这台电脑上的本地便携版（`启动.bat`）和在线版数据互不相通

---

## 1. 快速开始

**Windows 便携版（推荐给人用）**

1. 双击文件夹里的 `启动.bat`（黑窗口别关，关掉 = 关掉软件）
2. 两秒后浏览器自动打开 `http://127.0.0.1:3210`
3. 首页把视频拖到虚线框里 → 等它自己跑完 → 在画面上点一下五通（牙盘中心）→ 出结论

**从源码跑（给开发者）**

```bash
bun install        # 只装 @mediapipe/tasks-vision
bun run server.ts  # 等价于 bun start
```

需要 [Bun](https://bun.sh)。浏览器用 Chrome / Edge 新版都可以。

> 端口 3210 被占用时会自动换 3211、3212…，看黑窗口里打印的地址。
> 没装 Bun 的 Windows 用户：去 Bun 官网下 `bun.exe` 放进本文件夹即可，`启动.bat` 会优先用它。

## 2. 怎么用（3 步）

1. **拖视频**：MP4 / MOV / WebM / MKV，侧面对着车拍，至少连续踩 4 圈。
2. **等它自己跑**：扫描帧时间戳 → 自动选近侧腿 → 自动识别骨架，进度都在页面上。
3. **点一下五通**（牙盘中心）：分圈要用，必须选手点。点完立刻出结论。

然后在右侧「**姿势标准**」里选：

| | 大组（公路车） | TT / 铁三（休息把） |
|---|---|---|
| 舒适 | 坐得直，长途省力 | 上身不用压太低 |
| 中立 | 常见公路姿势 | 常见 TT 姿势 |
| 激进 | 更趴、更气动 | 压得很低，风阻最小 |

选什么就对照哪一套参考范围——**切换后结论立刻重算，不用重新识别**。

拍摄要求：固定正侧机位、全身入画（肩肘髋膝踝+鞋）、避免逆光、稳定功率和踏频。达不到会直接影响精度，页面「拍得怎么样」会给出提示。

更多操作：拖点纠正关键点（↑↓ 微调，Ctrl+Z 撤销）、←→ 翻帧、空格播放、导出逐帧 CSV / HTML 报告、两条记录按曲柄相位并排对比。

**接 Frame Geo 车设（可选）**：在 [frame-geo](../frame-geo) 里点「保存」导出 `Frame-Geo.json`，到记录页右侧「3. 车设与骑行信息」点「导入 Frame Geo 工程」选它（或把 JSON 直接拖到卡片上）。会把车型 / 尺码 / Stack / Reach / 坐高 / 后移 / 垫圈 / 把立 / 弯把 / 胎宽带进记录和导出的报告。**只做记录，不参与角度判定**；文件缺字段就跳过，其它车型对不上名字就照原样显示 id。

## 3. 结果怎么看

每条指标一张卡：

- **数值**：例如 `146.2°`
- **判定标签**：🟢 在范围内 / 🟡 擦边偏低 1.5° / 🔴 偏高 8.0°
- **参考范围**：例如 `参考 140–150°（大组 · 中立）`
- **建议**：偏了的话给一个方向性提示（"先只把座垫升高 5mm，其他不动，同条件重拍"）
- 点卡片跳到代表帧；「依据 / 疑点 / 复测方法」折叠着，想看再展开

最上面是**总评**：几项在范围内、哪项偏离、如果只动一样先动哪个。曲线图里绿色带就是当前档位的参考范围。

评判口径（全部是画面二维投影角度）：

| 指标 | 怎么量 | 判哪一帧 |
|---|---|---|
| 膝内角 | 髋–膝–踝夹角 | 一圈里最大（腿最伸，约在曲柄最低点） |
| 髋角 | 肩–髋–膝夹角 | 一圈里最小（髋最闭合，约在曲柄最高点） |
| 躯干角 | 肩–髋连线与水平线的夹角（越小越趴） | 一圈里最小 |
| 肘角 | 肩–肘–腕夹角（越小手肘越弯） | 一圈里最小 |

判定规则：在范围内 = 🟢；超出范围但幅度 ≤ max(2°, 区间宽度×25%) = 🟡 擦边；再大 = 🔴 偏离。
有效完整圈不足 3 圈时不下结论，只给可核验片段。

## 4. 参考范围从哪来，怎么改

数字是**综合公开资料**的常用区间，不是标准答案，也不是诊断：

- Pedalyze · [TT & triathlon bike fit: angles and position](https://pedalyze.bike/en/guides/tt-bike-fit)
- BikeFittr · [Free Bike Fit Angle Chart](https://www.bikefittr.com/bike-fit-angle-chart) / [Comfort vs Performance](https://www.bikefittr.com/blog/posts/basic-bike-fit-principles/bike-fit-comfort-vs-performance)
- Retül 标准（引自 Phil Burt《Bike Fit》，[PDF](https://www.circuitoultras.org/wp-content/uploads/2021/05/BikePositionl.pdf)）
- FitInspector · [TT & Triathlon Bike Fit](https://www.fitinspector.com/guides/tt-triathlon-bike-fit)
- BikeFit/LAB · [Methodology](https://fitlab.bike/methodology)

**要改数字**：只改 `public/js/ranges.js`，不动别的代码，刷新页面即生效。里面每个档位的 `ranges` 是「最小–最大」两个数（度），`ADVICE` 是建议措辞。

## 5. 数据存哪 / 隐私

```
data/records/<记录id>/
  video.*        上传的视频副本
  meta.json      名称、姿势/档位、近侧腿、五通、裁剪区间、骑行信息
  landmarks.json 每帧时间戳、原始 33 点关键点、9 个标注点（含手动纠正）
```

- 程序不发起任何联网请求；模型和推理库都在 `public/models/`、`public/vendor/`
- 删除记录 = 上面整个文件夹一起删，不可恢复
- 导出报告 / CSV 只有你自己点了才会生成文件

## 6. 目录结构

```
TT-BikeFit/
  启动.bat            双击启动（Windows）
  bun.exe             便携版自带运行时（不进 git）
  server.ts           Bun 服务：静态文件 + 记录 API + 视频 Range 播放
  public/
    index.html / style.css
    js/app.js         界面、视频、标注、曲线、导出、对比
    js/metrics.js     纯计算：角度、插值、分圈、汇总、判定（可单测）
    js/ranges.js      参考范围表 + 建议文案（想改数字改这里）
    js/framegeo.js    读 Frame-Geo.json，把车设翻成人话（只记录不参与判定）
    js/framegeo-lib.js 从 frame-geo 抽出来的车型/把组翻译表（_gen_fg_lib.js 生成）
    js/report.js      CSV / HTML 报告
    models/           pose_landmarker_{lite,full,heavy}.task（离线）
    vendor/mediapipe  MediaPipe tasks-vision（离线）
  data/               你的视频和记录（不进 git）
```

## 7. 已知限制（实话）

- **二维投影**：单侧平面角度，拿不到另一维；不做左右对称推断，不算真实风阻，不诊断伤病。
- **没有标定**：不给毫米级调整量；建议里说的 5mm / 10mm 是常见调整步长，不是从画面里算出来的。
- **没有做过双标注精度验证**（误差目标还没测）。
- **脚踏轴**没有自动识别，初始取前掌点；要更准就在几帧上手动拖到踏板上。
- **姿势、机位不同时不能直接比**：对比功能要求相同机位、相同功率、相同踏频。

## 8. 许可

代码：[MIT](LICENSE) · 姿态模型：[MediaPipe](https://developers.google.com/mediapipe)（Apache-2.0）
