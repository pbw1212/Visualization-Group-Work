# The Reddit Review · Reddit 政治讨论可视分析

可视化课程综合实践第五题（**Reddit 政治倾向的大规模文本可视分析**）。

系统围绕核心问题 **「一篇热帖能否代表整个政治社区？」**，对比美国 Reddit 自由派社区（`r/Liberal`）与保守派社区（`r/Conservative`）在 **2020 年美国大选**（2020-10-27 至 2020-11-10）与 **2021 年国会大厦事件**（2020-12-30 至 2021-01-13）前后 15 天的新闻分享、评论分布、同题用词/政治短语、情绪倾向与跨派别真实直接回复，并支持**连续移掉单篇或多篇热帖**检验宏观差异是否由少数爆款帖子驱动。

---

## 界面预览

| 01 讨论概览与单帖占比 | 02 事件前后变化（含紧凑联动时间线） |
|---|---|
| ![讨论概览](04_分析结果与验证/实测截图/01_讨论概览.png) | ![事件前后变化](04_分析结果与验证/实测截图/06_国会事件前后对比.png) |

| 03 同题用词、政治短语与逐日情绪 | 04 跨派别互动关系图与立场分布 |
|---|---|
| ![同题用词与情绪](04_分析结果与验证/实测截图/03_同题用词与语气.png) | ![跨派别回复与对话](04_分析结果与验证/实测截图/05_跨组回复与实际对话.png) |

| 05 NMF 主题语义空间与媒体源回音室 | |
|---|---|
| ![主题模型与媒体源](04_分析结果与验证/实测截图/12_主题模型与媒体源.png) | |

---

## 核心功能与多视图联动

系统采用报刊式极简纯白视觉与 **全站共享状态多视图联动（MCV）**，所有筛选条件（含双词短语模式 `mode`、对称日期复查 `sym` 与全向用户筛选 `user`）实时同步至 URL，支持撤销、重置与一键复制复现链接：

- **核心发现直达条**：页顶提供 5 条一键直达入口（大选日单帖占 72.9%、国会后科技治理跃升、`term` 词频虚高 92%、跨派回复 6/9 来自同一对用户、媒体源重合仅 6.4%）。
- **01 讨论概览**：15 日双社区时间线（支持点选/拖选日期、键盘方向键扩展、切换 **评论数 / 加权估算 / 新闻分享帖 / 发言人** 及独立/统一刻度）+ 动态比例色带与真实标题排行；支持**连续移掉 1 至 10 篇热帖**，时间线与话题条同步以斜纹虚线框标出移掉前的原始高度。
- **02 事件前后变化**：保留顶部全宽紧凑 15 日联动时间线（淡赭事前/淡绿事后，对称复查时以斜纹标出剔除日）；对比表采用与党派色解耦的**松绿（上升）/ 赭褐（下降）**发散条，自动标注小样本社区（`n < 50`），并提供可写入 URL 的**对称日期复查（前后各 6 日）**。
- **03 同题用词与情绪**：在选定新闻议题下对比 VADER 自动情绪汇总条（悬停展示 120 条复核实测误差率）、**15 日逐日负面情绪占比折线**（空心点标示 `<5` 条小样本日，点击日期下钻）与每千条频率哑铃图，支持切换**单词 / 政治短语**（`mode=words/phrases` 写入 URL，前后端统一词表），移掉热帖后标题与摘要按实际变化社区动态汇报。
- **04 跨派别回复**：基于事件前 60 天历史发言判定双方立场（支持 `≥70% / ≥80% / ≥90%` 敏感性检验），提供社区跨派率、样本漏斗、2×2 方向矩阵、**抽样用户历史立场连续分布散点图**（左侧独立槽展示无记录人数，双侧阈值竖线随下拉框实时滑动）、**交互式 SVG 跨派互动关系网络图**（点击发出者或纯接收者节点按 `user` 双向筛选）以及真实父子对话实录。
- **05 主题与媒体源**：呈现 `k=10` NMF 的 **2D t-SNE 语义投影散点图**（支持社区/主题着色切换、点击质心筛选主题、点击圆点锁定单帖及**矩形框选**）、**Top-12 归一化特征词权重与词空间最近邻**（点击特征词跳转 `03` 面板查语境），以及基于完整分享库的**双社区 Top-10 媒体域名回音室与 Jaccard 重合度**（点击任意域名通过 `domain=` 联动全站）。

---

## 在线演示

无需本地环境即可直接访问已部署的静态在线版本（与本地 FastAPI 版本功能与计算结果一致，全部筛选、分词统计、情绪汇总与跨派回复网络均在浏览器端完成）：

- **Hugging Face Space**：[https://huggingface.co/spaces/futility/the-reddit-review](https://huggingface.co/spaces/futility/the-reddit-review)
- **直连页面**：[https://futility-the-reddit-review.static.hf.space/index.html](https://futility-the-reddit-review.static.hf.space/index.html)

---

## 快速运行

本仓库已内置运行网页所需的全部**匿名化处理后数据**（约 4.2 MB），克隆后无需重新下载原始语料即可直接运行。

### macOS / Linux

```bash
python3 -m pip install -r requirements.txt
./03_可视分析系统/启动系统.sh
# 或手动启动：
python3 -B 03_可视分析系统/server.py
```

### Windows（PowerShell）

```powershell
python -m pip install -r requirements.txt
python -B .\03_可视分析系统\server.py
# 或双击/运行：powershell -ExecutionPolicy Bypass -File .\03_可视分析系统\启动系统.ps1
```

启动后浏览器访问 [http://127.0.0.1:8768/](http://127.0.0.1:8768/)；按 `Ctrl+C` 停止服务。

### 静态站点打包（Hugging Face Static Spaces / 任意静态托管）

```bash
python3 -B 03_可视分析系统/build_static.py --out <输出目录> --hf-readme
```

该脚本导出 `index.html`、`style.css`、`app.js`、`static-engine.js` 与紧凑化 `data.json`（约 2.97 MB），可直接部署至 Hugging Face Static Spaces 或任意静态文件服务器（无需后端进程，无冷启动休眠）。

### 容器化在线部署（Render / Docker）

仓库根目录提供轻量 [Dockerfile](Dockerfile)、[.dockerignore](.dockerignore) 与 [render.yaml](render.yaml)（默认监听 `0.0.0.0:7860` 并读取 `PORT` 环境变量）：

```bash
docker build -t reddit-review .
docker run --rm -p 7860:7860 reddit-review
```

如需独立运行 FastAPI + DuckDB 后端，可部署至 Render Web Service 或任意 Docker 环境。

### 独立复算与真实浏览器回归验证

服务启动后，在另一个终端运行以下脚本（自动按 `msedge → chrome → chromium` 选择可用浏览器，完成 289 组 API/DuckDB 复算 + 9 项非法参数拦截 + 双分辨率全交互与版面回归）：

```bash
python3 -B 03_可视分析系统/验证脚本/verify_overview.py
python3 -B 03_可视分析系统/验证脚本/verify_analysis.py
```

---

## 仓库目录结构

| 目录 / 文件 | 说明 |
|---|---|
| [01_老师原始资料/](01_老师原始资料) | 课程题库、评分标准、提交要求及项目报告模板 |
| [02_数据与处理/](02_数据与处理) | 完整数据处理/改进 `k=10` 主题建模/情感与主题审计脚本、匿名化分析表与[数据说明](02_数据与处理/数据说明.md) |
| [03_可视分析系统/](03_可视分析系统) | FastAPI + DuckDB 后端、前端源码、浏览器端等价引擎（`static-engine.js`）、静态打包脚本（`build_static.py`）、自动化回归脚本与[运行说明](03_可视分析系统/运行说明.md) |
| [04_分析结果与验证/](04_分析结果与验证) | 可复现的[分析路径与核心发现](04_分析结果与验证/分析路径.md)、11 张实测截图与 JSON 验证记录 |
| [05_设计与实施说明/](05_设计与实施说明) | 视觉规范、选题与视图映射、阶段记录（[项目设计与阶段安排](05_设计与实施说明/项目设计与阶段安排.md)） |
| [Dockerfile](Dockerfile) / [.dockerignore](.dockerignore) / [render.yaml](render.yaml) | 容器化在线部署配置（适配 Render 或自托管 Docker） |
| [requirements.txt](requirements.txt) | 跨平台兼容的 Python 依赖清单 |

---

## 数据来源、隐私与大文件说明

- **公开原始数据来源**：
  - [Reddit Ideology Database v2](https://data.mendeley.com/datasets/2tdr9sjd83/2)（Ravi & Vela, 2023，原始归档约 681 MiB；说明：课程题库链接指向同源 v1，本项目采用官方更新版 v2，SHA-256 为 `034ccf05fec940aa7083fa3180c9cd0149b5b1988612767654ad5300fe6b7a14`）
  - [Arctic Shift](https://github.com/ArthurHeitmann/arctic_shift)（Reddit 历史帖子、父子评论树与历史参与计数）
- **仓库排除项（详见 `.gitignore`）**：
  - `02_数据与处理/原始数据与档案/` 包含 681 MiB 原始归档、未匿名化的原始评论树以及本地匿名化密钥 `local_hmac.key`，依据隐私规范**不上传至公开仓库**；
  - `articles.parquet`（114 MB）与 `articles_topics.parquet`（约 90 MB）超出 GitHub 单文件体积限制且仅用于重训 NMF 主题模型，**不影响可视分析系统运行**。如需从头全量复算，请按 [02_数据与处理/数据说明.md](02_数据与处理/数据说明.md) 顺序执行数据处理脚本。
