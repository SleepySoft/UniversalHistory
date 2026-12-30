# Web 测试

浏览器测试包含独立控件的离线双实例、增量更新、布局导入导出、销毁和原生模块接入。工作台的几何回归与性能采样通过 Playwright 拦截脚本注入内部探针。独立控件用例直接运行发布脚本。

[Web 时间轴压力测试](../experiments/web_stress/README.md)覆盖旧库样本和最多 5 万条合成记录，分别测量平移、缩放、导入与实时增删。

在 UniversalHistory 目录和 Python 3.10+ 虚拟环境中执行。

```bash
python -m pip install -e ".[test]"
python -m unittest discover -s tests -v
python -m pip install playwright
python -m playwright install chromium
python -m unittest discover -s tests/web_tests -v
```

已安装 Chrome 时可跳过 Chromium 下载，在 PowerShell 中设置 `$env:UH_BROWSER="chrome"` 再运行浏览器测试。测试使用临时本地端口与内存事件，覆盖横纵向分区、准星、跨纪年进度、提示避边与布局持久化。

原 Qt 测试说明见 [归档](../recycled/docs/testing.md)。

文件测试使用临时库创建、保存并重开文件，浏览器回归用模拟的 GitHub 和发布 API 响应验证导入，无需访问公网。

Agent 追加接口测试见 `tests/test_agent_entry.py`。浏览器测试还会在草稿编辑期间提交批次，核对筛选线索、焦点、视口、暂停恢复与版本冲突。

Live 测试监听网页请求，确认常规增删改及暂停恢复未重读来源和完整索引。横纵两种方向下，对重叠新增、移动、删除分别比较局部绘制与完整绘制的 Canvas 像素，并核对准星、分区和未改动事件的位置。

窗口布局回归覆盖长事件跨屏、缓冲区补算、横纵向缩放方案复用及屏外删除后重新定位。

混排回归覆盖四级单点显示与缩放回差、超长事件可见标题、横纵平移、缩放往返、同日事件分组、手动拖动不改日期和 Live 增删后继续平移。使用同一套 Playwright 命令运行。
