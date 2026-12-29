# HOW · Agent API 与 Web 前端（F10/F11）

## Agent 追加事件

从当前工作台的 `GET /api/agent/skill` 获取 [录入技能](../../../SKILL/universal-history-entry/SKILL.md)。技能使用同一服务实例。工作区在内存中，另开服务不会更新原网页。未提供认证或权限隔离。

从 `GET /api/schema` 的 agent 字段发现接口，通过 `GET /api/agent/cli` 获取同版本 [Python 脚本](../../../SKILL/universal-history-entry/scripts/uh.py)。脚本向 stdout 输出 UTF-8 JSON，失败时向 stderr 输出 JSON 并返回非零退出码。

`GET /api/agent/search?q=赤壁&start=200年&end=220年&limit=10` 在已加载事件中检索摘要与标签。可传入精确的 source，时间按区间相交筛选。将 next_offset 作为下次请求的 offset，直到返回 null。结果含原始时间、解析日期和 UUID，按需通过 `GET /api/events/{uuid}` 获取正文。

### 批量录入

1. 通过 `GET /api/sources` 的 path 确定目标文件。原样使用对应 source，避免将显示名称或筛选结果当作文件。
2. 向 `POST /api/agent/events` 发送以下结构，检查返回的 path、start、end、duplicate。

```json
{
  "source": "从 /api/sources 返回值复制",
  "dry_run": true,
  "events": [
    {"title": "示例事件", "time": "2001-01-01", "labels": {"tags": ["示例"], "event": ["正文"]}}
  ]
}
```

3. 将 dry_run 改为 false 提交。同一来源每批 1–100 条。服务端计算 JDN，校验整批后在同目录暂存文件并替换，成功后才更新 Workspace。旧 .his 字节原样保留，追加部分先回读比对。JSON 保留原有记录及顶层字段，序列化格式可能变化。
4. 同来源、同标题、同起止时刻且字段相同则跳过。字段不一致或文件被外部修改返回 409，来源未绑定返回 404，输入或回读校验失败返回 422。无强制覆盖参数。added 只统计实际写入数，预览新记录不分配对外 UUID。

## 网页订阅与副作用

- `/ws?index=true` 推送新增或修改后的索引，删除通知携带 UUID。原 `/ws` 的完整通知契约保持不变。网页以约 120 毫秒为窗口，按 UUID 保留最后状态。常规增删改不重新获取来源或全量索引。
- 有活动筛选时，网页将本批新增或修改的 UUID 追加到原筛选查询，每次最多 64 个，例如 `GET /api/events?uuid=a&uuid=b&include_labels=tags%3Akeep`。服务端将 UUID 集合与其他条件取交集，删除直接在本地移除。
- 修改日期时释放旧位置，新增或移动的事件优先使用空余轨道，轨道饱和时沿用末轨兜底。其余事件不重新排布。绘制裁剪到新旧位置的时间范围，覆盖跨线索的连接线。未落入视口的变化不触发画布绘制。只读详情按需重取当前记录，正在编辑的内容不被替换。
- 拖动、对话框打开期间延后应用。暂停时保留最多 500 个不同 UUID 的最新变化，恢复时批量处理。重新连接、变更来源、积压超限或同步失败时重新取索引。来源及路径未变化时比较差异并继续使用原分区。手动加载或改变布局仍会重新计算几何。
- 编辑器保留当前表单。GET 返回 revision，网页编辑时通过 POST /api/events 传回。现有记录内容变化或被删除时拒绝过期保存并保留草稿。旧客户端省略 revision 时仍按原契约处理。此保护不等于多进程事务或协同编辑。
- 收到通知只说明工作区有变化，Agent 应以写入响应和 UUID 回查为准。原有通用事件接口默认仍为内存操作。


> 实现：`universal_history/service/`（`agent_api.py` / `__main__.py` / `web/index.html`）。
> 设计动机见 `../why/04-agent-and-web.md`；本篇登记已实现的最小契约。

## 1. 服务端（service/__main__.py）

```bash
python -m universal_history.service [--host 127.0.0.1] [--port 8000]
                                   [--allow-root PATH] [file1.his file2.json ...]
```

- 命令行文件按扩展名分流：`.json` 走 `JsonFileAdapter`，其余走 `HisFileAdapter`，全部加载进**一个共享 Workspace**；
- REST/WebSocket 挂在 `/api/*` 与 `/ws`；`service/web/` 存在时以 StaticFiles 挂到 `/`（html=True）；
- PyInstaller 冻结运行时经 `sys._MEIPASS` 解析 web 目录（`packaging/service.spec` 已把 translations 与 web 打进 bundle）。

## 2. REST 契约（service/agent_api.py，`create_app(workspace=None)`）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/schema` | LLM 友好的字段/label 约定描述 |
| GET | `/api/sources` | 已加载 source 及事件计数 |
| GET | `/api/events` | 查询；参数 `source`、`focus_label`、`include_labels`、`exclude_labels`、`time_from`、`time_to`（JDN µs）；返回 **index 形**（摘要 + 指针，见 `04-models.md` §2） |
| GET | `/api/events/{uuid}` | 单个事件全量字段 |
| GET | `/api/parse_time?text=` | 自然语言时间 → JDNTimestamp µs（复用桌面端解析器） |
| GET | `/api/files` | 列出 `--allow-root` 暴露的 `.his` / `.json` 文件（返回 opaque file id） |
| POST | `/api/files/load` | 按 opaque file id 加载允许文件；不接受客户端路径 |
| POST | `/api/events` | upsert 事件（body 为事件 JSON） |
| DELETE | `/api/events/{uuid}` | 删除事件 |
| POST | `/api/sources/{source:path}/save` | 将 source 写回其加载时的服务端允许文件；`{"force": true}` 可在 409 冲突后覆盖 |
| WS | `/ws` | 广播全部 Workspace 信号（event_added/updated/removed、source_loaded/removed），供 Agent 与 Web 前端实时同步 |

- `app.state.workspace`、`app.state.hub`、`app.state.source_paths` 与 `app.state.file_fingerprints` 暴露给测试与嵌入方；`tests/test_agent_api.py` 和 `tests/test_service_files.py` 用 FastAPI TestClient 覆盖。

## 3. Web 前端（service/web/index.html）

- Canvas 网页应用，**对齐桌面端工作台**：菜单栏、Thread 布局、Thread Manager（侧别/share/order/axis offset）、平移/缩放、悬停提示、LOD 刻度、横纵切换；
- 历法换算（含 BCE 天文纪年、1582 切换、闰日）由 JS 重实现，已用 Node 与 Python 端 `JDNTimestamp` 逐点对拍一致；
- 数据全部经 §2 的 REST/WS 契约，不直接读文件；
- `Files…` 面板可浏览/加载服务端允许文件；
- 右键时间轴可新建/编辑/删除事件、快速录入、切换侧别、移除视图 Thread；筛选结果复用 `__filter__` Thread；
- 富事件编辑器包含 Form / Label Tags、focus 校验、dirty 确认和 Ctrl+S；网页提交使用 persist=true，写入归属文件后再更新 Workspace；
- Thread side/share/order/axis offset/orientation/筛选条件保存在浏览器 `localStorage`。

## 4. 边界

- 认证/权限、proposal/review 协同模型仍未实现（`PROJECT_STATUS.md` 未完成项）；
- 网页支持允许目录、启动文件和导入库，详见 [文件访问](../../file-access.md)。网页覆盖外部磁盘变更需用户确认。Agent 追加接口没有强制覆盖选项。
