# 配光工作台

用于前期照明设计的浏览器工具。生成 IES 或 LDT，计算矩形房间的多灯布置，并打印配光和室内照度报告。配光文件、图表和计算均在浏览器中处理。

[在线生成器](https://pyw110001.github.io/photometry-workbench/#generator) · [在线照度计算](https://pyw110001.github.io/photometry-workbench/#calculator) · [在线配光报告](https://pyw110001.github.io/photometry-workbench/#report)

当前照度计算版本由 `release/room-reflection` 分支发布。 [计算改进与实测结果](VERIFICATION.md#工作面计算条件与逐点复核)

## 本地启动

在项目目录运行以下命令，预览将监听本机 4175 端口。

```powershell
npm.cmd ci
npm.cmd run build
npm.cmd run preview -- --port 4175
```

[打开生成器](http://127.0.0.1:4175/#generator) · [照度计算](http://127.0.0.1:4175/#calculator) · [配光报告](http://127.0.0.1:4175/#report)

开发时可运行 `npm.cmd run dev`。生产构建位于 `dist/`，可由静态 HTTP 服务提供。

## 使用

- **深色模式**可从顶部开关切换。首次使用时读取系统主题，浏览器会记住手动选择。两类 A4 报告均以白底打印。
- **界面过渡**用于页面导航、生成模式以及照度视图和方案切换。开启系统的减少动态效果设置后，切换会立即显示。
- **生成器**支持按 LED 参数和光束角生成轴对称或双 C 平面。角度表模式保留输入的绝对光强，并按 1° 插值。可展开 IES 文本、复制、下载 IES 和 LDT，或将当前灯具转入照度计算。
- **照度计算**接受转入的灯具和本地 Type C IES/LDT。每份配光可作为独立方案比较。自动布置优先使用手动灯数，否则由目标照度推算。关闭自动布置可编辑行列和间距。平面、轴测和两向立面共用布置几何与照度数据。
- **计算条件**可为当前方案设置维护系数和灯具输出比例。已知实际光中心时，可在空间尺寸里覆盖默认安装高度。采样可选 25 × 25、40 × 40 或自定义行列，工作面四侧可分别退边。逐点统计、热图与 A4 报告使用同一计算范围。
- **空间反射**按天花、四面墙和地面的漫反射估算工作面照度。默认查看总照度，可切换直射与反射图层。固定布灯可直接比较不同反射比，自动布置与方案比较继续使用流明法估算。
- **报告**提供当前配光的极坐标曲线、分区光通量和光强表。照度页可另行打印当前方案的房间条件、布置图及计算结果。两类打印件均按 A4 排版。

IES 输出为 LM-63-2002，LDT 输出为 EULUMDAT 绝对光度。两种格式的文本元数据使用 ASCII，PDF 保留网页中的中文。多光源配置的 LDT 采用文件中的第一套光源参数。 [EULUMDAT 绝对光度约定](https://dialux4.support-en.dial.de/support/solutions/articles/9000073286-absolute-photometric-luminaire-data-in-eulumdat-format)

## 验收

```powershell
npm.cmd test
python -B scripts\verify_browser.py --reference
```

浏览器验收需要已启动的本地预览、Python Playwright 和 Chrome。`--reference` 会访问公开的参考计算器，并在离线浏览器会话中用工作台生成的测试 IES 对照结果。验收脚本将截图、PDF、样例配光文件和数值记录写入 `output/qa/`。

[验收记录](VERIFICATION.md)

### DIALux evo 逐点对照

在同一工况使用 EVO 的「只限直射光线」与标准反射计算，分别记录工作面照度。两次运行使用相同的配光、光中心、场景输出、维护系数和计算坐标，关闭日光。可在 EVO 的「计算对象」中为水平计算面指定固定网格。 [DIALux evo 计算对象](https://evo.support-en.dial.de/support/solutions/articles/9000115440-calculation-objects)

把同一坐标的两个值合并成一条 `points` 记录。下方为输入格式示例，`direct` 和 `total` 仅用于演示 JSON 字段。

```json
{
  "name": "A",
  "reference": "EVO 版本、场景及两次计算的记录",
  "photometry": "fixture.ies",
  "daylight": false,
  "room": { "length": 10, "width": 5, "height": 3, "workplane": 0.75 },
  "range": [0.5, 9.5, 0.5, 4.5],
  "fixtures": {
    "height": 2.9,
    "rotation": 0,
    "maintenanceFactor": 1,
    "outputPercent": 100,
    "positions": [[5, 2.5]]
  },
  "reflectance": { "ceiling": 70, "walls": 50, "floor": 20 },
  "points": [{ "x": 5, "y": 2.5, "direct": 100, "total": 120 }]
}
```

尺寸和坐标用米，照度用 lx。以房间 X、Y 起端为原点，`range` 依次是 X 最小和最大坐标、Y 最小和最大坐标。`positions` 列出所有灯具的光中心，灯具共用一个高度、水平转角和输出设置。工作台以 C0 朝 +Y 为 0°，正角绕 +Z 旋转。每个 X/Y 组合提交一个点，可按任意顺序排列，最多 4,096 点。配光路径相对于工况文件。

```powershell
node scripts/compare_evo.mjs case-a.json case-a-differences.json --refine
```

脚本输出逐点差值、汇总指标、配光哈希与各项阈值。反射参考由 EVO 两次结果逐点相减。`--refine` 分别提高面片密度和射线数，记录对反射的影响。输出文件需使用新文件名。退出码 0 表示所给参考值通过阈值，2 表示至少一项超限或反射未收敛，1 表示输入或运行有误。

## 发布

推送到 `release/room-reflection` 后，GitHub Actions 会运行测试、构建并将 `dist/` 发布到现有 GitHub Pages 站点。也可以在 Actions 中选择该分支手动运行 Publish GitHub Pages。
