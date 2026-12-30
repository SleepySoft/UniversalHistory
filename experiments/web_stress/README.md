# Web 时间轴性能基线

在 UniversalHistory 的 ed3f9c8 上，若以接近 60 帧为目标，3,000 条就值得关注纵向和全景缩放。横向局部缩放在 5,000 条明显掉帧，7,500 条已低于 30 帧。平移到 10,000 条仍接近 60 帧。频繁编辑时，单个 YAML 文件的大小可能更早影响响应。

## 浏览与载入

帧率为每秒处理的动画帧数。局部从 20 年视野开始，全景从 440 年开始。耗时列为毫秒，P95 指横向局部缩放的同步输入处理时间。除旧库外下表均为单文件 JSON。

|事件数|横向局部平移|横向局部缩放|横向全景缩放|纵向局部缩放|P95|加载 API|加载后打开网页|
|---:|---:|---:|---:|---:|---:|---:|---:|
|175 旧库|59.9|59.9|61.3|60.0|4.5|106|327|
|1,000|59.9|59.9|60.5|59.9|13.1|62|259|
|3,000|59.9|58.3|50.6|38.9|24.6|305|286|
|5,000|59.9|41.3|33.9|22.4|32.5|638|411|
|7,500|59.9|23.5|20.1|—|47.6|1,369|500|
|10,000|59.9|15.3|15.4|8.6|74.7|2,138|641|
|20,000|47.5|6.5|8.5|—|180.3|7,792|1,470|

横向复测每项取 48 帧，3,000、5,000、10,000 条局部缩放分别为 59.5、42.7、16.4 帧/秒。7,500 条只在复测中采集。将同一组 10,000 条记录均分成 5 条线索后，局部缩放提升至 24.7 帧/秒，加载仍需 2,229 ms。

## 持久化和 Live

以下为从发出请求开始的累计毫秒数。新增和删除各执行一次，反映量级，不能据此推断尾延迟。

|数据|新增 HTTP 返回|新增同步到页面|删除同步到页面|
|---|---:|---:|---:|
|YAML 100|80|235|234|
|YAML 500|315|474|484|
|YAML 1,000|634|794|768|
|YAML 3,000|1,911|2,068|2,103|
|YAML 5,000|3,407|3,602|3,427|
|YAML 5 × 1,000|677|816|818|
|JSON 5,000|72|259|266|
|JSON 20,000|309|687|799|

## 优先验证的改动

1. **缩放时减少重复布局。** 10,000 条局部缩放的同步处理、layout、draw 中位数分别为 61.1、55.8、4.6 ms，20,000 条为 142、136.3、5.4 ms。三项独立统计。10,000 条局部初始仅 375 个投影项落在时间窗口内，全景为 3,127 个，局部布局仍很慢。timeline-items.js 的 layoutBand 缩放时仍调用 layout.js 的 solve 处理整个线索。建议保留全局持续事件轨道，仅在可视时间范围和缓冲区内求解单点标签，再回归检查边界平移与增删稳定性。
2. **批量导入时建 UUID 索引。** [独立计时](lookup.py)在新 Workspace 上测 JSON 读取和绑定。1,000、5,000、10,000、20,000 次 get_by_uuid 分别占 14/55、383/615、1,452/1,919、5,982/6,851 ms。_add_silent 每条记录都查重，反复扫描已有事件，规模翻倍接近四倍耗时。该计时不含 HTTP。
3. **减少 YAML 整文件写入次数。** yaml_adapter.py 的 yaml_bytes 处理整份文档，还要序列化并校验。5,000 条时大部分等待发生在 HTTP 返回之前。现阶段可按主题拆文件，后续可评估将一批录入合并为一次持久化。

## 测试口径

- Windows，i5-12400，32 GB，Playwright 驱动无头 Chrome 159.0.8154.113，1440 × 900，zh-CN。单客户端连接本机临时 FastAPI 服务，每档新建临时库和浏览器上下文。
- 0 代表复制旧库中国朝代表、三国时期事件、三国时期人物三个 .his，仅浏览。合成记录用种子 1097，起点均匀分布于 1800 至 2199 年，70% 单点、30% 持续 7 至 365 天，中文短标题。多文件按生成顺序均分。
- [交互脚本](motion.js)每个 requestAnimationFrame 向画布派发一次鼠标事件，沿时间轴正弦往返 ±65 px，或 Ctrl 加滚轮连续放大四次再缩小四次。每项预热四帧。fps 取样本数除以帧间隔总秒数，短窗口可能略超 60。frame 包含调度等待，handler 仅为同步 JS，draw 不含后续 GPU 合成。visible 按时间轴相交统计，含聚合项。这里没有测物理显示延迟、连续输入积压、并发写入或 Qt 性能。
- load_ms 从列目录后开始，覆盖所有文件加载请求。page_ms 从导航至页面记录数正确、布局非空且同步队列空闲，ready_ms 再等默认布局保存完成。
- [写入脚本](live.js)在横向初始视图向第一条线索新增再删除同一事件，均带 persist=true。http 为请求返回，live 等页面 allEvents 同步后再等一帧，含 Live 的 120 ms 防抖，saved 继续等布局写入完成。纵向开关只影响后续交互。
- [分档结果](baseline.jsonl)每行一个配置，run 按下列顺序标为 a、confirm、v、y、multi、ymulti。各动作记录中位数、P95、最大值及超过 50/100 ms 的次数。阈值随硬件、时间密度、文字长度与分组变化。

## 复测

在已初始化两个子模块的 UniversalHistory 目录、激活的虚拟环境中执行。输出文件按行追加。基线使用本机 Chrome，PowerShell 中设置 $env:UH_BROWSER="chrome"。默认使用 Playwright Chromium。

~~~bash
python -m pip install -e ".[test]" playwright
python -m playwright install chromium
python -m experiments.web_stress.run --out results.jsonl
python -m experiments.web_stress.run --out results.jsonl --sizes 3000 5000 7500 10000 --samples 48
python -m experiments.web_stress.run --out results.jsonl --sizes 0 1000 3000 5000 10000 --vertical
python -m experiments.web_stress.run --out results.jsonl --sizes 100 500 1000 3000 5000 --spans 20 --samples 24 --format yaml
python -m experiments.web_stress.run --out results.jsonl --sizes 5000 10000 --sources 5
python -m experiments.web_stress.run --out results.jsonl --sizes 5000 --sources 5 --spans 20 --samples 24 --format yaml
python -m experiments.web_stress.lookup
~~~
