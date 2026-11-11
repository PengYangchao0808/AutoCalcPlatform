# ACP-NEXT 修复记录 · 2026-11-06

本轮修改面：项目恢复、默认任务栏、配置更新稳定性、化学网络接入、首页与浏览器导航。未提交真实模型/QC/LSF 作业，未删除原始研究数据。

## 根因与处理

1. 当前 Windows 服务使用 `%LOCALAPPDATA%/acp/runs` 的空库；原项目位于工作区 `ACP_runs/acp_jobs.db`，名称 BCB_Allene，ID f8022072-48bf-43c8-83e6-d4daac8106b0。复制恢复到 `artifacts/BCB-restored-runs`，保留原项目、任务 ID、状态和关联。4 条 jobs 的 ID/status/project 与原库逐行一致；原 tasks 投影保留不清理。迁移工具新增 `--source-prefix`，正确转换 WSL 路径和序列化 spec/JSON 中的路径，使用 SQLite backup 保留已提交 WAL，兼容 Windows 长路径。原库未迁移就地改写。
2. 全局任务区域默认收起；三主视图和未确定视图均使用收起策略，旧存储偏好不覆盖页面默认。用户仍可显式打开；切换视图、模式、首页时恢复默认。隐藏后暂停任务模块，异步挂载完成后也补做暂停。
3. 配置组合模块去除子模块重复订阅，对重复／不相关上下文更新去重，保留未提交的输入节点；隐藏时延迟外层渲染，恢复后更新。尺寸档位属性仅在变化时写入，避免无效布局写入。未将这些测试等同于真实浏览器视觉验收。
4. 发现结构索引器只由旧结构列表懒启动，导致直接打开网络时无历史结构。改为由服务生命周期启动和停止，继续共用原索引器与 Data 端口；网络 GET 保持 cache-only。BCB 恢复后图接口返回 2 species + 2 structure，无已记录 TS／反应边，不补造科学关系。图接口兼容探测按项目及 adapter 隔离，防止一个项目 404 降级所有项目。空态提供绘制／导入和重读，去掉重新计算引导。
5. 左上角标志改为可访问的首页按钮；首页保留选中项目和模块草稿，沿用 dirty/flush 判断。独立 NEXT 接入浏览器前进／后退，回放不新增历史，取消离开会恢复历史位置；DSH 不接管宿主浏览器历史。项目选择改走现有 dirty-first 切换。

## 运行与恢复

- 当前入口： http://127.0.0.1:8765/next/ 。刷新后在项目选择器中选择 BCB_Allene。
- 本轮启动 Windows 本机服务，绑定 127.0.0.1:8765，使用恢复副本；启动前已确认该本机端口可绑定。未停止或改写原 WSL 服务及其数据。
- 固定数据源启动脚本：`artifacts/start-restored-next.ps1`，显式绑定恢复副本；端口已占用时拒绝重复启动。日志和 PID 位于 artifacts/next-controller.*。
- API 依赖安装在工作区 `artifacts/next-python-deps`，未更改全局 Python 环境。该目录和恢复数据是本机运行工件，不是发行内容。
- 原始数据仍位于 `ACP_runs`。不要用同名空项目代替恢复，也不要把源库和恢复副本并行当作可写权威。当前本机服务以恢复副本为权威。
- 已同步重建 DSH assets，但没有重启外部 DSH 进程或声称安装态面板已验收。

## 验证与边界

- 最终前端完整模块回归：1370 PASS / 0 FAIL。
- 相关后端／迁移／网络／索引回归：77 PASS；最后关闭顺序与迁移补验 3 PASS（为前述范围的复验，不累计）。
- ruff、compileall、git diff --check 和 DSH build --check 通过。
- 真实本机 API：项目列表包含 BCB_Allene；图为 2 分子 + 2 结构；现网 HTML 和相关静态文件 SHA-256 与工作区一致。见 projects.json、graph.json、verification.json。
- 浏览器视觉与持续频闪：NOT_VERIFIED。内置浏览器连接本机失败；Windows 原生浏览器自动化授权等待超时，未执行 UI 操作。不能将模块/API PASS 当作浏览器视觉 PASS。
- 非本轮已有改动（DSH client 与 attempt/PES 文件等）保留，没有回退或提交。
