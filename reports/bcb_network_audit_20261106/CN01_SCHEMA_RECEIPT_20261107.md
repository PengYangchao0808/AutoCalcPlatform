# CN-01 第一切片：契约损坏不降级

日期：2026-11-07。范围：客户端读取错误语义与静态产物；不是 CN-01 整包退出回执。

## 修改

- `frontend/js/client/chemistry-graph-query.js`：graph v1 的成功 HTTP 响应若未声明协商 schema，返回 `E_SCHEMA`，不再静默读旧图。404/405/501 的既有兼容回退保留；5xx 保持错误。
- 查询测试同步新预期，并验证切换 Controller 请求适配器会清空缺失缓存，旧适配器的迟到响应不会更改新适配器支持判断。
- 用既有构建器重新生成 DSH 静态资源；未启动或重启服务。

## 验证

| 范围 | 命令 | 结果 |
|---|---|---|
| 网络模块回归（新增 Controller 用例前） | `node frontend/js/module_tests/run_all.js reaction_network` | PASS：68 passed / 0 failed |
| 查询测试（含新增 Controller 用例） | `node frontend/js/module_tests/run_all.js reaction_network_query` | PASS：8 passed / 0 failed |
| DSH 生成 | `node frontend/dsh-plugin/scripts/build.mjs` | PASS：38 文件，digest `f44ba3181703fbf5` |
| DSH 资源一致性 | `node frontend/dsh-plugin/scripts/build.mjs --check` | PASS |

## 兼容与剩余门

旧服务路由缺失仍走旧图，只读行为保留。曾依赖错误 2xx 响应回退的服务现在显示错误，这是任务要求的显式失败。未改变 wire schema、数据或科学身份。

版本/健康/能力发现及界面投影、反应与分析按钮能力门、同一请求适配器内部切换 Controller 的失效接缝、源码/资源/运行版本比较、发布回滚清单仍待实现。NEXT/DSH 真实浏览器、真实后端双版本及独立安装为 NOT_VERIFIED。接口双评未完成。没有执行生产部署、QC、模型或 LSF。

工作区开始时已有广泛未提交改动（含网络模块、API、资源产物及架构文档）。本回执仅描述上述增量，不为既有改动背书；DSH 生成产物包含当前工作区源文件，发行候选仍需固定完整 revision。
