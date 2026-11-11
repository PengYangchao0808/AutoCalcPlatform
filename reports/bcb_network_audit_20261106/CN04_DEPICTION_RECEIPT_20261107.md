# CN-04 二维描绘生产与读取

INT_S 和 INT_P 已分别生成真实二维 SVG。原目录的最低能结构文件经重新读取，摘要匹配恢复库各自的登记结构源。图像来自登记的异构 SMILES，产物附带电荷、多重度、身份方案、绘图规则和 RDKit 版本。两张图的 SHA-256 不同。[真实 BCB 描绘预览](CN04_BCB_DEPICTION_PREVIEW.json) · [安装与摘要回执](CN04_CCCP_DEPICTION_INSTALL_20261107.json)

| 物种 | 登记结构源 | 绘图规则 | RDKit |
|---|---|---|---|
| INT_S | `ss_21f4c557152ccb240815b8b6` | `rdkit-2d-svg-v1` | 2026.03.3 |
| INT_P | `ss_e766623018d1d5757d9f810e` | `rdkit-2d-svg-v1` | 2026.03.3 |

Graph v2 通过 `include_depictions=true` 读取项目目录内的已准备资源，核对当前登记与结构摘要后才投影。选择显式参数以保留图查询和项目文件读取的两种授权范围。数据读取验证被动 SVG 格式，图像只保留绘制路径，背景由界面负责。GET 的接口回归在绘图器被替换成抛错函数时仍成功读取，并拒绝了变更摘要后的旧图。

76 项接口、绘图、Foundation 和 CCCP 隔离回归通过。独立 CCCP wheel 离线安装后，隔离解释器在缺 RDKit 时返回 `backend_not_importable`。显式加入本机用户目录的 RDKit 后，安装包生成的两张 SVG 与预览逐字节一致。这项验收覆盖 CCCP 安装和绘制。Web/DSH 发布、真实界面展示和缺图文案仍待验收。

可用 `PYTHONPATH=src` 运行 `python scripts/acceptance/acp3_prepare_network_depictions.py --database <登记库> --project <项目ID> --inventory <CN03原库清单>`。将标准输出作为准备结果审阅。运行目录资源发布和前端默认请求接入仍待完成。

## 描绘索引发布（2026-11-10）

准备与发布已拆成两条独立步骤。新增 `scripts/acceptance/acp3_publish_network_index.py`：它按 `schema` 识别浏览/描绘索引，用各自 pydantic 契约重新校验，核对索引 `project_id` 与请求项目一致，从活动数据库读取该项目 `run_root`，然后**默认只做 dry run**。`--write` 才写入 `<run_root>/network-depictions.v1.json`（原子替换）；已存在不同版本时必须显式 `--replace`，旧版本先备份为 `.bak-<摘要前 8 位>`；`--verify` 只核对已发布文件与准备文件逐字节一致。任何拒绝都不写盘并返回退出码 2。

真实 BCB 描绘预览 dry run 结果为 `would_write`：2 条描绘、18,348 字节、摘要 `sha256:073b902c465da07fda9939d94ddd2553b6f878ef043fe000972ab896a844cc71`，目标为恢复库项目目录下的 `network-depictions.v1.json`。测试 3 项覆盖 dry run 不写盘、写入后幂等、`--verify`、跨项目/非法 schema/不符合契约/未知项目的拒绝，以及 `--replace` 备份。

真实运行目录的正式写入仍需数据变更审阅；本轮只在一次性回放副本上验证了写入与复核。
