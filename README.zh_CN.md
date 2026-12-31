# UniversalHistory

在迁移仓库中，本机默认启动时，**打开文件** 会列出 `../History/depot` 下的资料，不自动加载。指定文件、`--library-dir`、`--allow-root` 或其他监听地址时，仅使用显式配置和个人资料库。

点击地图上的单个地点即可查看该地在全部已加载时段内的独立时间轴。横轴在下，竖轴在右，拖动分隔线调整大小。

选择 **视图 → 地图与地域线索**，可按地域添加线索。工具栏的 **地图** 下拉框可切换浮动、并排、仅地图或仅时间轴。

网页工作台通过 [HistoryTimeline 公开 API](docs/spec/how/22-history-timeline.md) 使用时间轴。坐标、分轨、绘制、准星和增量更新由控件负责，工作台管理文件、编辑、网络和布局持久化。可直接打开[离线双实例示例](universal_history/service/web/history-timeline/demo.html)。

Python 3.10+ 历史时间轴。FastAPI 提供 REST 和 WebSocket，浏览器使用 Canvas 绘制。桌面代码与原说明见 [recycled](recycled/README.zh_CN.md)。

[地理视图](docs/spec/how/23-history-map.md)支持浮动、并排、仅地图和仅时间轴。可按准星年份查看地名与历史图层，框选或绘制区域建立地域线索。默认离线地形，现代街道需联网。自建图层保存在当前站点的浏览器中，可导出 GeoJSON。内置清代地名与示意路线，精确历史疆域需要另行导入。

[清朝史阅读框架](https://github.com/SleepySoft/History/tree/master/depot/China_CN/清朝史/)从 1583 年建州起兵至 1912 年清帝退位，分为 160 条事件和 47 位人物两个 JSON 文件。可按主次和主题筛选，也可直接阅读[带来源和人物关联的编年表](https://github.com/SleepySoft/History/blob/master/depot/China_CN/清朝史/阅读表.md)。本批尚待原典复核。

[明朝史试编](examples/ming/)含 50 条待复核记录，可用于检查单点挂靠和多线对照。[递归研究技能](SKILL/history-research/SKILL.md)从一个事件或年代出发，先梳理有出处的主线和转折，再按节点编号展开支线。默认交付阅读草稿，保留未决问题和续查入口。[历史对象模型](docs/spec/how/18-object-model.md)区分现有记录、已支持的阶段挂靠与规划中的证据和实体关系。

[正文与 YAML 标注方案](docs/spec/how/19-document-yaml.md)已支持独立 YAML、Markdown 或 TXT 正文与同名 YAML 配对。原文和事件分别保存，一篇文章可标注多条事件。

[旧库时间解析对照](experiments/time_trial/README.md)覆盖 480 条时间字段和 60 段原文，另有 18 项历法核验。试验不改变工作台解析行为。

[时间表达式离线原型](experiments/time_expressions/README.md)演示缺失依据时保留原文、补充后重新求值、冲突时阻止下游误用。原型与工作台共享基础解析器。

[ADR-0001](docs/adr/0001-historical-time.md) 已采纳[历史时间设计](docs/spec/how/20-historical-time.md)，保留原文和标准表达式，按需求解为 JDN 时间对象，在现有时间轴混排。已接入网页、YAML、REST 和实时更新。可打开[时间表达示例](examples/time-expressions.yaml)试用。旧库 480 条时间字段中 427 条可求解，53 条待解。当前支持 EDTF 子集，年号依赖显式历表依据。

## 安装与运行

在本目录激活虚拟环境后运行。独立使用时请将示例路径替换为自己的数据目录。

```bash
python -m pip install -e ".[test]"
python -m universal_history --allow-root ../History/depot
```

打开 [本地工作台](http://127.0.0.1:8000/)，通过 **打开文件** 加载后自动定位主要时段。按 **Home** 回到主要时段，按 **Ctrl+0** 或点 **全部时段** 查看包括远古记录在内的全景。命令行也可直接传入文件路径。`python -m universal_history.service` 使用同一入口。

服务默认监听本机，尚无认证。允许目录中的文件可以被网页写回，试用时建议指定数据副本所在目录。

## 文件与归属

点击 **Open files** 或按 Ctrl+O。**Local library** 可按文件名或路径搜索已授权目录。这里直接打开的文件会原地保存。**Create file** 可新建 `.his`、`.json`、`.yaml` 或 `.yml`。新建或导入 `.md`、`.txt` 时自动创建配套 YAML。设备导入可同时选原文和已有标注。

**Import from device** 通过系统选择器读取设备文件。**Import URL** 支持 HTTPS 直链和 GitHub 文件页。**Browse API** 请求目录，选中一项后才下载。三种导入都在服务端创建可编辑副本，默认保存在 `~/.universal-history/files`，可用 `--library-dir PATH` 指定。单文件上限 16 MiB。设备文件会上传至当前服务，修改不会自动同步回设备原件或远端。

**单文件规模建议**　频繁编辑的 YAML（含正文配套标注）每文件建议 500 条左右，接近 1,000 条时可按主题或年代拆分。JSON 可先按每文件 5,000 条规划。以上是响应速度建议，超过仍可使用。导入另有每文件 16 MiB 的硬上限。拆分主要减少单次保存耗时，同时打开多个文件时，缩放仍受加载总量影响。见[性能实测](experiments/web_stress/README.md)。

全局 **New event** 需要明确选择保存文件。在线索内新建和快速录入使用该线索绑定的文件。已有事件锁定文件归属，编辑区显示实际路径。空文件和删除最后一条事件后的文件仍可继续录入。

时间轴只加载索引。单击查看 **Details**，切换 **Content** 才加载简介、正文及附加标签，编辑也会加载完整事件。详见 [文件访问协议](docs/file-access.md)。

## 时间轴操作

按 **G** 或点击 **时间跳转**，输入 `前221`、`1368-01-23` 或 `1368/1644` 后按回车。单个年份默认显示前后共 30 年，时间段会完整放入视野。勾选 **保持当前缩放** 可只移动中心。按 **Home** 返回主要时段。

长年份按万、千万、亿显示，保留精确年数。跳转时 `公元前170万年` 指固定纪年，`170万年前` 从浏览器当前年份回推。后者仅用于导航，不会把相对日期写回史料。

默认取景按线索分别计算，再合并范围。每侧最多略过 5% 的起止时间端点，且相邻端点的间隔须超过中间 90% 时间跨度的十倍（跨度至少按一年计算）。不足十条有日期的事件时保留全范围。此规则只调整视野，刷新会保留上次视野。

- 旋转到纵向后，事件标题和线索文件名正立竖排，从上向下阅读。年份数字保持成组，月日和时分另起一行。横纵布局分别测量文字并缓存轨道位置。
- **视图 → 线索背景色** 和 **轨道分隔线** 可独立开关。默认都开启，浏览器会记住选择。切换显示不改变事件位置。
- 用 **Layout & sources** 分配两侧线索、排序、设置相对权重。拖动时间轴调整两侧空间，拖动相邻线索间的分隔条重新划分空间。浏览器会保存布局。
- 拖动画布平移，Ctrl + 滚轮围绕光标缩放，**Rotate timeline** 切换横纵方向。
- **Crosshair** 开关控制十字准星。空白处显示日期。事件提示首行显示标题和时间，第二行显示准星日期及持续进度或所属、同期事件。问号标记不确定时间，聚合标记预览两条。提示框靠边时换侧。
- 单击事件查看详情，双击编辑，右键在线索中快速录入。**Filter** 生成内存中的结果线索。

## Agent 录入与即时刷新

在已打开工作台的服务上使用 `$universal-history-entry`。例如，“将这份材料中的事件录入已加载的 中国史.his，保留出处”。技能通过 `GET /api/agent/skill` 提供，仓库副本见 [SKILL.md](SKILL/universal-history-entry/SKILL.md)。

Browse 支持全文检索、无日期筛选和同标签查找。Write 可以只写 Markdown。AI 分析由用户手动触发，需配置 UH_AI_URL、UH_AI_MODEL 和可选的 UH_AI_KEY。详见[资料与复合事件设计](docs/spec/how/17-historical-evidence.md)。

顶栏可即时切换简体中文和英文。首次使用跟随浏览器，手动选择保存在当前站点。切换语言不修改史料、文件名或 API 字段。

新增语言时复制 [zh-CN.js](universal_history/service/web/zh-CN.js)，修改语言代码、自称和译文，在 index.html 中将新脚本放在 i18n.js 之后、i18n.init() 之前。以英文原句作键和回退值。初始界面文字及标题、提示、无障碍标签自动绑定，动态文本调用 tr("Saved {file}", {file})。保留命名占位符，避免翻译用户内容和内部标识符。

[命令脚本](SKILL/universal-history-entry/scripts/uh.py) 只需 Python 3.10+。在当前 README 所在目录运行。若网页使用其他端口，在子命令前加 `--url http://127.0.0.1:端口`。用 `/?year=211&years=46` 可将网页定位到以 211 年为中心的约 46 年范围。

```bash
python SKILL/universal-history-entry/scripts/uh.py sources
python SKILL/universal-history-entry/scripts/uh.py search 赤壁 --start 200年 --end 220年
python SKILL/universal-history-entry/scripts/uh.py batch --source 中国史.his events.json
```

`add` 和 `batch` 默认只预览。核对实际路径、日期与重复项后加 `--commit` 保存。

- Agent 按路径核对来源，预览解析日期及重复项，再向 `POST /api/agent/events` 提交。一次最多 100 条，只追加到一个已加载文件。
- **Live** 默认开启。新增、修改、删除按 UUID 合并，只重绘受影响的时间段。未改动的事件保持轨道位置，视口、分区、准星和编辑草稿保持不变。拖动或打开对话框时暂缓。暂停期间缓存变化，恢复时批量应用。断线或积压过多时会重新获取索引校准。
- 暂停只控制网页对通知的跟随。后端照常保存，主动加载、筛选、保存和刷新页面仍会获取当前数据。单个工作区由所有客户端共享，尚未提供身份认证，请限于可信本机使用。

详见 [Agent 接口与同步规则](docs/spec/how/16-agent-api.md)。

### 混合事件布局

大线索按可视时间范围和两侧缓冲区计算单点位置，持续事件沿用全局分轨。反复缩放可复用最近的布局。全景首次缩放仍会受到事件总量影响，详见[压力测试](experiments/web_stress/README.md)。

持续事件按实际起止日期绘制，标题在可见部分居中。单点的圆点标定日期，引导线连接可避让的悬浮标题。缩小时标题逐级收起，空间不足时点击 **+数量** 查看分组或放大。

- **Layout & sources** 可按线索选择 Auto、Periods first 或 Points first。持续事件按时间区间分配轨道，同一线索中前段结束与后段开始使用相同的明确年份或日期时，共用一个交接点。无分支的连续区间优先同轨，例如黄帝时期、夏朝、商朝和西周。色块不留时间方向的空隙，也不设最小宽度。点击共用边界时选中后一段。轨道容量不变时，缩放、平移和普通增删保留已有持续事件的轨道。单点标题可以动态避让、浮在色块上或在拥挤时简化。**View → Optimize layout** 主动整理空隙。
- **Alt + 拖动** 调整色块或单点标题的轨道，不改变日期。右键可取消手动位置，或重新排列本线索。
- [独立布局文件](docs/spec/how/21-layout-files.md)与数据文件同目录。默认布局自动保存。在 **布局与来源** 中选择线索，先点 **布局另存为…** 创建副本，再手动保存修改或载入其他方案。
- **Shift** 对照准星时间上的多条线索，**空格** 冻结或释放当前提示。

## 测试

```bash
python -m unittest discover -s tests -v
```

浏览器测试单独运行，见 [Web 测试指南](docs/testing.md)。
