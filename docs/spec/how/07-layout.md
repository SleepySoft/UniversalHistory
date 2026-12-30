# HOW · Thread / Track 布局算法（layout）

## Web 版

[HistoryTimeline](22-history-timeline.md) 在[控件内部](../../../universal_history/service/web/history-timeline/history-timeline.js)按轴向区间分轨，再投影到横纵画布。[Live](../../../universal_history/service/web/live.js) 将变更批量交给 applyChanges，控件只重新计算变动线索，并裁剪新旧位置重绘范围。

### 稳定性

- 每个 Thread 单独保留 UUID、Track、标题相对锚点的偏移和宽度。沿轴平移只更新屏幕投影，布局不依赖视口边界。缩放时按像素密度和轨道容量缓存最近 32 种排列，缩放往返时先复用原排列。
- 同一比例下优先保留原位置，修改时间的事件重新找空位。删除不压缩其余轨道，原分组中的事件可利用释放的空间。新增、时间改变与缩放共用同一求解器。显式整理清空自动缓存。手动固定随浏览器的线索配置保存，空间不足或固定项互相冲突时仍需避让。
- 先为持续事件分配轨道，再放单点。Auto 优先将文字放在邻近空轨，Periods first 和 Points first 决定哪一类靠轴。时间条、浮动标题、远景圆点分别检测碰撞。标题无空轨时可浮在时间条上，持续事件标题会避让。

### 绘制与密度

持续事件按起止时间定位，最窄 2 像素。标题在可见段扣除圆点和文字后最宽的空隙居中，不足 26 像素时隐藏。单点锚在真实时间，引线连接可偏移的标题。默认圆点在线索靠轴侧的基线上。只有 part_of 中恰有一个同线已排布且时间覆盖该点的持续事件，才将圆点置于该条上。

放大时在每天 0.014、0.065、0.65 像素处分级，缩小时退出阈值为对应值的 82%。由远到近显示圆点、短标题、长标题和空间足够时带日期的标题，拥挤时可降级。

没有空位的事件在线索外沿按时间聚合，点击标记可查看记录或聚焦时间范围。聚合仅影响显示，不改变来源、事件内容或筛选。按住 Shift 可查看当前时间包含的持续事件及附近单点。空格可暂时固定提示，开始拖动或缩放会解除固定。

## 归档桌面实现

以下保留原有 PyQt 设计作为迁移对照。网页端已替换末轨叠放策略。

> 实现：`recycled/universal_history/render/layout.py`。旧版对照：`history_legacy_spec/how/09-thread-track-layout.md`；新策略决策：`migration_analysis.md` §8.5。

## 0. 概念层级（正式术语）

渲染与交互的概念分三级，**Track 是正式的一级**（术语表见 `migration_analysis.md` §8.4）：

```
TimelineView（控件，轴居中）
  └── Thread（线索：绑定 source、有 align/share/配色；用户可管理）
        └── Track（轨道：Thread 内按宽度分出的平行带；布局级概念，
              无用户可见身份，但轨数公式、分配顺序、末轨兜底都是行为规格）
              └── Item（事件条/chip：一个 EventIndex 的布局结果）
```

- 用户管理到 Thread 级（增删、换侧、share）；**Track 不提供用户级配置**，唯一可调参数是每轨最小宽度（`MIN_TRACK_WIDTH`）；
- Track 的存在理由与行为规则（长优先、统一分配、末轨兜底）即本文件 §3 的算法，验收以 `tests/render_tests/test_layout.py` 为准。

## 1. 视觉常量

- `POINT_EVENT_PIXEL_WIDTH = 120.0`：单点事件卡片的固定屏幕宽度（§8.6「固定长度卡片」的落地）；
- `EVENT_MARGIN_PIXELS = 6.0`：事件间水平间距；
- `MIN_TRACK_WIDTH = 50.0`（与旧版 `REFERENCE_TRACK_WIDTH = 50` 一致）；
- `POINT_EVENT_PIXEL_HEIGHT = 24.0`：已定义未使用（预留）。

## 2. 结构

- `ItemLayout`：单事件布局结果——event（EventIndex）、逻辑矩形 x0/x1/y0/y1、is_point；`screen_rect()` 四角分别过 `logical_to_screen` 取包围盒（**旋转安全**）。
- `Track`：index、y0/y1、`occupied: [(x0,x1)]`；`has_space` 为**闭区间重叠检测**（首尾相接允许）——比旧版「只查端点落入」严格（旧版靠长优先排序规避包含情形，新版无此隐患）。
- `ThreadLayout`：`align ∈ {"left","right"}`；`share` 钳制 [0,1]（本侧横向空间份额）；默认色 track 浅灰 `(240,240,240)`、item 青绿 `(185,227,217)`（继承旧版 story 色）；`source` 绑定 Workspace source 用于刷新；`set_events` 存快照清 items（不触发 arrange，由视图层统一调）。

## 3. arrange() 核心算法

1. 轨道数：`track_count = max(1, int(thread_width / min_track_width + 0.5))`（四舍五入、至少 1 条——与旧版公式一致）；`track_height = thread_width / track_count` 重新均分（实际轨宽未必等于设定值，同旧版）。
2. **轨道从贴轴侧向外编号**（2026-09-19 修正）：正侧（y0≥0）轨 0 在 y0，负侧（y1≤0）轨 0 在 y1 端——两侧都「优先靠近轴」，横纵布局行为一致（此前负侧从远端排起，横布局上方 Thread 与纵布局左侧 Thread 行为相反）；末轨 = 最外侧轨。
3. **长优先排序**：key = `(-(until-since), since)`——持续时长降序 + 开始时间升序 tie-break（旧版依赖 sort 稳定性，新版确定性）。无时间事件排最前但随后跳过不布局。
4. **单点事件虚拟像素区间**：is_point → `x0 = time_x`、`x1 = time_x + 120`（120px 卡片**左缘锚定**在事件时刻，棒棒糖设计，见 [08-painting.md](08-painting.md) §4）；持续事件 → `[since_x, until_x]`。**单点与持续以同一套区间逻辑参与统一分配**——不再固定轨 0（§8.5 决策落地；回归测试：远处三个单点应占 ≥2 条轨）。
5. x1<x0 时交换（防御 BC 反向数据）。
6. **margin 外扩**：占用区间两侧各加 6px；存入 ItemLayout 时去掉 margin——**占用含边距、绘制不含**。
7. **分配**：顺序遍历轨道，首个 `has_space` 者接收。
8. **Fallback**：所有轨道放不下时**无条件压入最后一轨**（允许重叠）——与旧版一致，但新版两类事件统一适用。
9. **全量布局**：对所有事件布局（不做可见性裁剪）——继承旧版「全量重排保稳定」哲学；绘制与命中测试按可见范围裁剪（#19），布局本身保持全量。

## 4. 命中测试

`item_at_logical(pos)`：**逆序遍历** items（后分配者 = 较短/单点事件优先命中）——保证单点 chip 优先于底层长 bar 被点中。

## 5. 与旧版算法的关系

继承：轨道数公式、长优先、末轨兜底、全量重排、首尾相接允许。
优化：单点统一分配（§8.5）、重叠检测更严格、确定性 tie-break、移除无效的 3px 错位补偿 hack（旧版缺陷 #25）。
