# 文件访问与事件归属

UniversalHistory 可独立运行。本机默认启动时，**打开文件** 会列出 `depot/` 下的资料，不自动加载。指定文件、`--library-dir`、`--allow-root` 或其他监听地址时，仅使用显式配置和个人资料库。

## 单文件规模

**单文件规模建议**　频繁编辑的 YAML（含正文配套标注）每文件建议 500 条左右，接近 1,000 条时可按主题或年代拆分。JSON 可先按每文件 5,000 条规划。以上是响应速度建议，超过仍可使用。导入另有每文件 16 MiB 的硬上限。拆分主要减少单次保存耗时，同时打开多个文件时，缩放仍受加载总量影响。

[实测](../experiments/web_stress/README.md)中，YAML 500、1,000、5,000 条时新增并同步到网页分别约需 0.47、0.79、3.60 秒。JSON 5,000 条约需 0.26 秒。记录长度与机器性能会影响结果。

## 文件操作

| 入口 | 读取方式 | 保存目标 |
| --- | --- | --- |
| Local library | 服务端扫描 `--allow-root`、启动文件和文件库，通过文件 ID 打开 | 列出的实际路径 |
| Create file | 创建空文件并进入编辑器 | 文件库中的新文件 |
| Import from device | 浏览器文件选择器上传原始字节 | 文件库副本 |
| Import URL | HTTPS 下载，支持 GitHub 的 blob 文件页 | 文件库副本 |
| Browse API | 浏览器先取列表，选择后下载 | 文件库副本 |

文件库默认在运行服务的用户目录 `~/.universal-history/files`，可用 `--library-dir PATH` 指定。服务重启后通过 Local library 重新打开。副本独立于原件，不推送回远程。文件库不保存下载凭据。

## 发布 API 最小协议

在 Browse API 填入可直接 GET 的列表 URL。响应为以下对象或其中的数组。

```json
{
  "files": [
    {"name": "example.his", "url": "downloads/example.his"},
    {"name": "rome.uh.json", "url": "https://example.org/data/rome.uh.json"}
  ]
}
```

- 下载地址相对最终列表 URL 解析。支持 GitHub Contents 的 `download_url`，优先于 `url`。下载响应应为 UTF-8 的原始 .his、UniversalHistory JSON、YAML、Markdown 或纯文本文件。配对和保存规则见[正文与独立标注](spec/how/19-document-yaml.md)。
- 可试用 `https://api.github.com/repos/SleepySoft/History/contents/depot/example`，也可直接导入 `https://github.com/SleepySoft/History/blob/master/depot/example/example.his`。两个示例引用相同的事件，请在空工作区分别测试。
- 浏览器直接请求公开 HTTPS 地址，本地开发也允许 HTTP localhost 或 127.0.0.1。跨域服务需允许工作台来源的 CORS 请求。无认证、分页或自动同步。列表和单文件各限 16 MiB。网络请求超时 30 秒。

## 服务端约定

- `GET /api/files` 返回可浏览文件。用 `POST /api/files/load` 和 JSON 字段 `file_id` 打开。导入或新建使用 `POST /api/files/import?name=example.his`，请求体为原始字节，空体用于新建。仅接受单个文件名，禁止覆盖已有文件。
- `GET /api/sources` 的 `path` 给出实际归属文件。没有文件的内存来源在网页中仅供查看。一个 JSON 文件可含多个逻辑来源，保存时保留其余来源。跨文件的同名来源或重复 UUID 会拒绝载入，防止覆盖绑定。
- `GET /api/events` 返回时间轴索引。单击使用 `GET /api/events/{uuid}?summary=true` 读取标题、时间、人物、地点、组织和标签。正文与编辑使用 `GET /api/events/{uuid}`。完整文件在导入时解析，分层请求发生在浏览器与工作区之间。
- 网页新建和编辑使用 `POST /api/events?persist=true`，删除使用 `DELETE /api/events/{uuid}?persist=true`。先检查文件冲突并保存，再修改内存。磁盘变更返回 409，仅在确认后传 `force=true`。省略 persist 保留原有内存 API 语义。
