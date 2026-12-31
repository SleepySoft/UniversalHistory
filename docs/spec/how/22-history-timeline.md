# HistoryTimeline 嵌入指南

直接双击[离线示例](../../../universal_history/service/web/history-timeline/demo.html)即可查看两个独立实例。将同目录的 `history-timeline.js` 复制到自己的页面即可使用，无需构建或启动 Python。通过 HTTP 提供原生模块时，保留同目录的 `index.js`，用 `import {HistoryTimeline} from "./history-timeline/index.js"`。两种入口共用同一实现，经典脚本注册全局构造函数。

构造选项 `preferPointLabels: true` 让小尺寸时间轴在远景缩放时仍尝试为单点排布短标题。空间不足时仍可退回圆点或聚合。默认关闭。地图的[地点时间轴](../../../universal_history/service/web/history-map/place-timeline.js)使用这个选项。

## 最小接入

```html
<div id="chart" style="height:420px"></div>
<script src="./history-timeline.js"></script>
<script>
  const chart = new HistoryTimeline(document.querySelector("#chart"), {locale:"zh-CN"});
  const year = chart.fromYear;
  chart.addThread({id:"dynasty", title:"朝代", side:"left", events:[
    {id:"xia", title:"夏", time:{start:year(-2069), end:year(-1599)}},
    {id:"shang", title:"商", time:{start:year(-1599), end:year(-1045)}}
  ]});
  chart.fit("all");
  const off = chart.on("eventClick", ({threadId, eventId}) => console.log(threadId, eventId));
  chart.applyChanges({threadId:"dynasty", added:[
    {id:"zhou", title:"周", time:{start:year(-1045), end:year(-255)}}
  ]});
  // 页面卸载时调用 off() 和 chart.destroy()
</script>
```

## 数据与职责

- 宿主提供有明确宽高的容器和展示数据。文件归属、正文、时间解析、搜索、网络同步、编辑器、菜单和布局读写都留在宿主。控件自行处理尺寸变化、刻度、分轨、绘制、命中、准星和拖动，不访问 API 或本地存储。
- 线索的 `id` 在实例内唯一，事件的 `id` 在线索内唯一，均为字符串。同一事件可以出现在不同线索。事件可附加 `color`、`parentIds` 和自定义 `data`。数据按只读使用，修改时提交完整新记录。
- `time.start` 和 `time.end` 使用儒略日微秒值，省略结束时间表示单点。可用 `time.text` 保留原文。相接时段共享边界。允许直接传入后端 EventIndex，包括 `uuid`、`abstract`、`since`、`until` 和 `temporal.parts`。复杂时间也可传入同结构的 `time.parts`，详见[历史时间](20-historical-time.md)。
- `fromYear` 使用天文纪年，0 表示公元前 1 年。浏览器沿用 Number 投影，远古日期无法保证逐微秒往返。精确时间由后端保管，勿用像素逆算结果覆盖原始记录。

## 实例 API

| 用途 | 调用 |
| --- | --- |
| 线索 | `setThreads(list)` 全量替换，`addThread(item)`、`updateThread(id, changes)`、`removeThread(id)`、`getThreads()`。后者只返回线索配置。可设置 title、side（left/right）、weight、mode（auto/points/periods）、colors（背景和事件色），更新时用 index 调序。 |
| 事件 | `setEvents(threadId, records)` 替换单条线索，`applyChanges({threadId, added, updated, removed})` 也接受一组变更。added 和 updated 为完整记录数组，removed 为 ID 数组。一次批量更新只重算受影响线索，保留视口。 |
| 导航 | `goTo(us, {spanDays})` 可省略第二参数保留比例，`setRange(start, end)`、`fit("main")`、`fit("all")`、`panBy(pixels)`、`zoom(factor)`、`revealEvent(id, threadId)`、`revealTime(us)`。 |
| 视图 | `getViewState()`、`setViewState(state, {silent:true})`，含 centerJd（天）、pxPerDay、axisOffset、orientation（horizontal/vertical）、tips、threadBackgrounds、trackDividers。多视图联动时用 silent 防止回传。可单独调用 `setOrientation(value)`、`toggleOrientation()`、`setLocale(code)`。 |
| 布局 | `exportLayout(threadId)` 返回独立的版本 1 布局，`importLayout(threadId, layout)` 恢复。`pin(threadId, eventId, track, part=0)` 从 0 编号，以 null 解除固定。`clearPins(threadId)` 清除固定并重排，`optimizeLayout(threadId)` 保留手动固定，省略参数时重排所有线索。临时标签像素偏移不写入[布局文件](21-layout-files.md)。 |
| 命中与交互 | `positionAt(us)`、`timeAt(position)` 沿时间轴换算，`hitTest(x,y)` 使用相对画布左上角的 CSS 像素。`selectEvent(id, threadId)` 用 null 取消，`highlightEvents(ids)` 跨线索高亮。 |
| 准星与生命周期 | `setTooltipFormatter(info => info.rows)` 返回文本行数组，每行是字符串数组。传 null 恢复默认。可调用 `resize()`、`focus()`、`isDragging()`。移除容器前调用 `destroy()` 注销监听并释放画布。 |

`on(name, callback)` 返回取消订阅函数。事件按实例分发。

- `eventClick`、`eventDoubleClick`、`blankDoubleClick`、`groupClick`、`contextMenu`、`crosshairChanged` 提供命中信息。按命中对象可取 threadId、eventId、event、part、track、group、time、date、eventTime、progress 和坐标。命中信息中的 `side` 按当前轴线位置判断，横轴上方、纵轴左侧为 `left`，另一侧为 `right`，空白区域也有效。右键另有 clientX、clientY。
- `selectionChanged` 返回选中记录及标识，清空时返回 null。`threadChanged` 返回线索配置数组，`viewportChanged` 返回视口快照。
- `layoutChanged` 提供 threadId。宿主按需调用 exportLayout，自己决定何时保存。应用示例见[工作台](../../../universal_history/service/web/index.html)、[增量同步](../../../universal_history/service/web/live.js)和[布局保存](../../../universal_history/service/web/layout-files.js)。
