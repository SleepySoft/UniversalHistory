# 历史地理工作台

在两个仓库同级检出后，从 UniversalHistory 目录中启动带有[清朝史](https://github.com/SleepySoft/History/tree/master/depot/China_CN/清朝史)的工作台。要留住示例原件，可将两份 JSON 复制到自己的资料目录再启动。

```bash
python -m universal_history ../History/depot/China_CN/清朝史/清朝纪事.json ../History/depot/China_CN/清朝史/清代人物.json
```

[并排阅读](http://127.0.0.1:8000/?map=split&year=1853&years=30) · [浮动地图](http://127.0.0.1:8000/?map=mini&year=1644&years=30) · [仅地图](http://127.0.0.1:8000/?map=map&year=1911&years=5) · [仅时间轴](http://127.0.0.1:8000/?map=off)

## 地点时间轴

直接点击地图标记，或在“地点”中按现名、旧名搜索后选择地点。聚合标记需先选择具体地点。横轴在地图下方，竖轴在右侧。拖动分隔线或聚焦后用方向键调整大小。窄屏下地图会临时覆盖部分主轴，关闭地点时间轴后恢复。

- 子轴显示已加载资料里与该要素关联且可定位到时间轴的记录。地点别名共用匹配结果，同一条记录只计一次。即使地图只看 1853 年，点天京也能查看南京在其他年份的记录。“详情”中的列表仍跟随地图时段。
- 可独立平移、缩放，点击记录打开编辑器。切换方向保留子轴可视时段，双向箭头恢复全部时段。大小和方向保存在当前浏览器内。需要长期对照时，在“详情”中选择“添加线索”。
- 子轴复用独立的 `HistoryTimeline` 实例，通过 `applyChanges` 增量处理新增、修改、删除和地点变更。关闭时释放实例，不写主线索布局。没有可绘制记录时显示提示，第一条有时间的记录加入时自动定位。

## 阅读方法

- 工具栏的地理视图菜单随时切换。默认仅时间轴，保留原有工作区。拖地图左边缘调节宽度，窄屏改为上下分区，拖上沿调高度。拖浮窗左上角调整大小，双击浮图展开。切换保留时间中心和单位比例，可见时段随尺寸变化。
- **可见时段**按时间轴窗口取相交的事件，**所有时间**包含未定年事件，**准星年份**显示当年发生或持续的事件。移出时间轴后保留最后的准星年份，方便操作地图。底栏左右箭头逐年切换，点击日期可跳转。地名版本和历史图片按准星年或中心年切换。
- 悬停事件只高亮，底栏箭头提示屏外方向。选中后自动定位，开启锁定可阻止自动移动；主动点击定位仍会移动。准星在两个有明确点位的事件间给出首个点的球面距离和大致方位，多地点事件不推断行动顺序。地点详情列出当前范围内 250 公里内的相关点。
- 圆点代表地点，方形和 ≈ 表示地域示意点，数字代表同一小格中聚集的地点数。虚线路径仅表示所列节点之间的联系。地点列表可搜索别名。选择地点会高亮当前时段的相关事件，点击条目可回到时间轴和编辑器。详情中的地名仍能按标签检索，旁边的定位按钮打开地图。
- **地域线索**可由单个地点、地域下拉框、地图框选或自绘区域生成。普通框选依据点或图形的外接矩形，复杂边界宜画区域并勾选关联内部地点。内部判定排除示意点、支持多边形内洞。地域线索涵盖工作区所有时段，不随准星截断。与原文件共用同一条事件，Live 对地点修改、增删重新计算归属。在线索管理中可换边、排序、移除，移除不删除资料。
- 从“地点 → 未定位”选择名称并点击地图，核对坐标、地名和年代后保存。也能直接添加地点。编辑器的地点栏可在地名库加载后使用名称建议。当前事件还可在地点详情中单独关联，关联只写入浏览器内的地图数据。

## 图层和精度

离线地形来自 Natural Earth 1:5000 万地形晕渲、陆地、河流和湖泊，采用 Web Mercator。适合大范围观察，放大后会模糊。河道与海岸是现代示意，不能当作某年的历史地貌。选择现代街道才向 OpenStreetMap 请求当前视野的瓦片，服务方可获知访问地址和地图范围。重新加载默认使用离线底图。

- 从“图层”画路线或区域，依次点击地图，支持撤销顶点。完成时填写名称、起止年和出处，可绑定选中事件。折线长度是分段球面距离，不是实际交通里程。区域使用直线连接经纬度顶点，跨日期变更线的要素请先拆分。带年代的区域和普通线图层随观察年切换。可用不同 ID 表示不同年代的形状。
- 历史图片接受正北朝上的 Web Mercator PNG、JPEG、WebP。输入西、南、东、北的经纬度边界，可限制起止年并调透明度。一次保存一张，替换前会确认。旋转、透视变形或其他投影的旧图需要先在 GIS 软件中配准。
- [清代地名库](../../../universal_history/service/web/history-map/qing.geojson)含 87 个点、2 条示意路线及 4 个空几何记录。“全国”“各省”“沿海各省”和“昭莫多”不猜坐标。城市点采用现代城区或历史地点附近的参考位置，部分点由 GeoNames 对照，其他为人工近似。地域是阅读分组，不代表清代行政界线。天京与江宁等别称按观察年提示，按年建模会简化同年改名及不同政权并用的情况。移用于其他时代或地区时，可关闭清代地名库，避免同名误配。
- 目前没有内置逐年疆域。可导入有来源的 GeoJSON 历史边界。多来源存在争议时建议分成独立要素、标明来源和适用年代。

## 数据约定

历史文件继续使用 `labels.location` 名称数组，也可提供 `labels.place_ids` 指明稳定 ID。REST 和 Live 的事件索引只额外携带非空的 `locations`、`place_ids`，地图不逐条拉正文。位置在地名库中解析，不回写原事件。ID 可排除同名歧义。名称按 Unicode NFKC、首尾空白及大小写规范化后精确匹配，多个候选且没有显式匹配时保留待定位。

GeoJSON 使用 FeatureCollection，坐标顺序为经度、纬度。支持 Point、MultiPoint、LineString、MultiLineString、Polygon、MultiPolygon 和空几何。每条要有名称，推荐填写唯一的字符串 ID。

```json
{
  "type": "FeatureCollection",
  "features": [{
    "type": "Feature",
    "id": "example:nanjing",
    "geometry": {"type":"Point","coordinates":[118.79,32.06]},
    "properties": {
      "name":"南京","aliases":["天京","江宁"],"region":"江南",
      "names":[{"name":"天京","start":1853,"end":1864}]
    }
  }]
}
```

`start`、`end` 为含端点的天文纪年。可选字段包括出处 `source`、仅绑定指定事件的 `eventIds`（UUID 数组，配合 `match:false` 停用名称匹配）、`approximate` 示意点、`schematic` 示意路线、`containsPlaces` 自动关联内部地点。导入先检查全部要素，同 ID 替换需确认。用户自建同名地点优先于内置条目。

地图偏好和地域线索定义存于当前站点的 localStorage；自建、导入和绑定保存在 IndexedDB。同一浏览器、同一协议域名端口下共享，换端口不会跟随。导出 GeoJSON 包含当前启用的地名库和自建要素，不包含底图、栅格图片、线索配置或历史正文。清理浏览器数据前请导出并保留原始图片。

## 组件边界

[HistoryMap](../../../universal_history/service/web/history-map/history-map.js) 依赖同目录 Leaflet 和样式，接收容器与可选的 center、zoom。setData 接收含 feature、name、count 的数组，highlight 接收要素数组。fit、setView、getView、setBase、setImage、resize、destroy 管理视图。on 监听 pick、blank、view、outside、error 并返回取消函数。组件不调用事件 API。

[HistoryPlaces](../../../universal_history/service/web/history-map/places.js) 处理时段、名称、空间包含关系。[宿主](../../../universal_history/service/web/geography.js) 负责与 [HistoryTimeline](22-history-timeline.md) 联动、存储和操作流程。时间轴公开 visibleRange、centerYear、yearAt 和 crosshairLeave，地图不读取其内部布局。

## 资源与授权

- [Natural Earth 公有领域条款](https://www.naturalearthdata.com/about/terms-of-use/)适用于[地形](https://naturalearth.s3.amazonaws.com/50m_raster/SR_50M.zip)和[物理地理矢量](https://www.naturalearthdata.com/downloads/50m-physical-vectors/)。本地 earth.webp 将两者投影、着色并合成为 6144 像素方形地图。
- [GeoNames](https://www.geonames.org/export/) 的 cities15000 数据按 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) 使用。地名库选取部分坐标并添加别称和分组，相关条目的 source 保留 GeoNames 链接。
- [Leaflet 1.9.4](https://leafletjs.com/) 随附 [BSD 许可](../../../universal_history/service/web/history-map/Leaflet-LICENSE.txt)。现代底图遵循 [OpenStreetMap 署名](https://www.openstreetmap.org/copyright)和[瓦片使用政策](https://operations.osmfoundation.org/policies/tiles/)，不提供离线预抓。
