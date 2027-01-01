# 自由正文与独立 YAML 标注

[靖难之役原文](../../../examples/sidecar/靖难之役.md)和[配套 YAML](../../../examples/sidecar/靖难之役.md.yaml)包含一个持续事件和两个阶段单点。样例复用[明朝纪事](../../../depot/中国史/历代史/10-明朝-事件.yaml)的三个 UUID，请分别加载两种表示，避免重复定义。

## 试用

在 UniversalHistory 目录安装依赖后运行。命令打开项目样例，修改会写回文件。希望保留原件时，在网页的设备导入中同时选择两份文件，使用导入副本。

```bash
python -m pip install -r requirements.txt
python -m universal_history --allow-root examples/sidecar examples/sidecar/靖难之役.md.yaml
```

1. 打开[明初时间轴](http://127.0.0.1:8000/?year=1400&years=12)，点击“燕王起兵”，进入正文页，再点“定位引文”。
2. 编辑事件或新建事件时，点“原文”，选中文字后点“引用选段”。保存事件才会写入 YAML。事件备注单独保存在 note 字段。也可手动触发“分析原文”，确认后把正文发送到已配置的 AI 服务，逐项采纳建议。
3. “保存原文”独立修改正文，不会自动分析或重写 YAML。原文变动后，找不到或无法唯一匹配的引文显示待复核。删除事件保留原文。删除某个父事件不会自动删除其他记录。

## 归属与访问

- 本地库打开 .yaml 或 .yml。独立 YAML 可以只保存事件，如 年表.yaml。配套文件在正文完整文件名后追加 .yaml 或 .yml，如 传记.md.yaml。正文支持 UTF-8 Markdown 和纯文本，自由书写，无需标题、章节或前置属性。
- 服务端仅开放已授权目录中同名且同目录的普通正文文件。单独授权一个 YAML 不自动授予其他文件权限。正文缺失时事件仍可使用。程序不从 YAML 读取任意路径。移动文件时将两份一起移动。
- 网页新建或导入单个 .md 或 .txt 时会创建同名 .yaml，已有同名文件时拒绝覆盖。设备可一次选正文和标注两份，配对导入统一生成 .yaml，JSON 请求总体上限 16 MiB。远程目录和 URL 每次只导入一个文件。
- 旧版 .his 和 JSON 继续走各自的 Adapter。YAML 写回会重新排版，注释不保留。避免把其他应用的配置当作事件文件。

## 数据约定

每条事件需要唯一字符串 id，网页和 Agent 创建时自动赋值。文件头可用 version、document_id 和 events。外部文件未提供 document_id 时按路径派生，首次写入时固定。程序新建文件直接生成 UUID。单点和持续时间分别写成 "1399" 和 "1399/1402"，也可使用 YYYY-MM、YYYY-MM-DD 和原有可解析日期。年份采用天文纪年。支持 [EDTF 子集与历史时间扩展](20-historical-time.md)。time_raw 保留与规范表达不同的原始时间文本。

title、time、brief、note 是单值。people、places、organizations、tags、references、part_of 和 related_events 是字符串列表。自定义字段放在 labels 下，值为字符串列表。evidence 是引文列表，可附 prefix、suffix 消除同文歧义。时间不明确时可以省略。未给时间文本而通过 API 提交精确端点时保存为两项 jdn_us 字符串。YAML 禁用别名和重复键。

同篇出现不暗示从属。part_of 指向阶段所属事件，检查本文件内的循环。跨文件可在另一份 YAML 顶层添加 mentions，引用已经定义的事件。加载两份标注后，详情可跳到引用它的其他原文。引用不会创建时间轴副本。

```yaml
version: 1
events: []
mentions:
  - event_id: a8d86321-3d3c-579d-853b-f10bcc4a0781
    evidence:
      - quote: 燕王朱棣在北平起兵
```

## 服务边界

- GET /api/sources 给出可用正文名。GET /api/events 和 WebSocket 索引只含时间、摘要、所属来源和布局所需的关联。GET /api/events/{uuid}/documents 列出关联正文。GET /api/document?source=...&event_id=... 返回全文、修订和引文位置。位置按统一为 LF 后的 Unicode 码点计数。无法唯一定位时 start 为空。
- PUT /api/document?source=... 接受 text 和 revision。事件写入沿用原有接口，网页采纳引文时附带 document_revision。检测到版本冲突时拒绝覆盖。原文更新单独通知，不重新排布时间轴。
- 网页与 Agent 使用相同工作区。外部直接编辑 YAML 后请重新加载。跨文件引用由已加载的文件解析，暂不做跨文件自动去重、级联或资料全文索引。搜索范围是事件及其标签。详见[对象模型](18-object-model.md)。
