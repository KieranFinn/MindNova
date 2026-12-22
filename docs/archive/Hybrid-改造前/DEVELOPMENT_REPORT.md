# DeepMind Query Hybrid · 返工与验收报告

## 交付结论

本轮要求的 V1 兼容、内容一致性、关键词检索、基础设施解耦、独立回归和干净副本复验均已完成。最终干净副本验收通过：**61 项后端测试、真实 V1 的两次 CLI 迁移、前端生产构建、单端口生产冒烟、5 项 Chromium 浏览器回归**。

这是本地实际验证结果，不代替第三方重新评分或宣称已通过外部全项目验收。

- 工作目录：`Deep_mind_hybrid/`；未修改原始项目。
- 未读取、复制或试迁移真实旧数据库，未修改任何真实数据库。
- 交付目录 `data/` 最终为空；测试、迁移和生产冒烟均使用临时独立数据库。
- 全程使用确定性 FakeLLM，未读取真实密钥、未调用付费模型、未发布远端。
- 未删除测试或通过降低断言通过验收。修正了错误 V1 固件，测试总数由返工前 46 项增加到 61 项。

## 本轮返工逐项结果

### 1. 真实 V1 数据兼容

唯一结构依据为 [KieranFinn/DeepMind_Query commit 56aa7c0 的 backend/db.py](https://github.com/KieranFinn/DeepMind_Query/blob/56aa7c0/backend/db.py)。其原始 DDL 保存在 `backend/scripts/v1_schema.sql`，生成器和独立测试都执行该文件，不再从新库反向构造旧结构。

- 真实 V1 的 `regions` 无 `root_node_id`，`nodes` 无 `depth`。根节点按本区根节点的 `created_at,id` 确定性选择；深度从父链推导并检测缺失父节点、跨区父节点和环。
- `regions.color/tags/last_active_at`、`nodes.last_active_at` 保留。
- `edges` 全字段保留并校验两端同区；不向运行图谱伪造额外线，图谱关系仍由 `parent_id` 推导。
- `knowledge_points` 全字段保留并校验区域和来源节点。由于 V1 没有来源消息 ID，不伪造为 `knowledge_cards`，也不进入依赖消息可见性的知识卡检索。
- `llm_cache` 全字段保留，Hybrid 模型适配器不读取旧缓存。
- `node_summaries` 不是该提交的真实 V1 表；仅作为可选后期扩展迁移，`through_seq` 按节点最大序号收敛。
- 旧子节点统一为 `legacy_unanchored=true`、`fork_message_id=null`，不猜测继承锚点。增量启动升级也覆盖真实 V1 缺失列。

### 2. 迁移内容一致性与冲突报告

`backend/infra/migration.py` 现在执行：

1. 源库只读打开、必要表/列检查、SHA-256 前后校验。
2. 重复 ID、孤儿、跨区域引用、节点环、边端点、知识来源及序号关系校验。
3. 写目标前逐 ID 比较全部映射字段，包含派生字段和 `(node_id,seq)` 唯一性，而非只比较数量。
4. 单事务写入，flush 后再次逐字段、唯一关系和目标引用复核。
5. 相同内容幂等跳过；相同 ID 不同内容抛出 `MigrationConflictError`，事务不提交，CLI 以退出码 2 输出结构化 JSON 冲突列表。
6. 写入异常回滚全部数据；成功报告明确给出 `content_consistent/relations_valid/verified_fields/inserted_counts`。

已实测冲突报告包含 `table/id/field/source_value/target_value`。在目标已有冲突的同时给源库新增消息，新增消息也不会部分写入。

### 3. 知识关键词匹配

- `GET /nodes/{node_id}/knowledge?query=当前问题&limit=20` 支持关键词检索，`q` 为别名；未带查询参数保留原列表行为。
- 支持英文/数字词、中文短语和 bigram，完整片段加权；按 `score` 降序及 `createdAt,id` 稳定排序，返回 `score/matchedKeywords`。
- 候选集先按区域和逐层分支锚点过滤，再评分；锚点后消息、兄弟分支、其他区域及未完成消息均不会泄露。
- 前端知识卡面板已接入当前问题检索、全部列表恢复、匹配词展示、空态及错误重试。
- HTTP 契约、排序、锚点可见性、双向兄弟/跨区隔离和浏览器路径均有自动化覆盖。

### 4. 业务层与基础设施解耦

- 新增 `backend/domain/ports.py`：仓储、UnitOfWork、EventBus、LLM 和持久化完整性异常端口。
- 新增 `backend/infra/unit_of_work.py`，由适配器封装 SQLAlchemy commit/rollback 和唯一约束异常。
- `backend/services` 不再导入 `infra` 或 `sqlalchemy`，不直接访问 `.db`、ORM 表对象或具体模型客户端，也不在服务内创建 SQLite 仓储。
- `backend/app/deps.py` 统一装配仓储、事务、上下文配置和 LLM；前端 HTTP/SSE 契约保持不变。
- 独立测试使用纯内存端口执行完整对话用例，不依赖数据库，证明运行时可替换基础设施；另有 AST 边界回归防止重新耦合。

### 5. 独立回归

新增 `backend/tests/test_rework_regression.py` 7 项：

| 测试 | 验证内容 |
|---|---|
| `test_real_v1_ddl_migrates_without_reverse_engineered_columns` | 独立执行真实 V1 DDL，断言源列集合无虚构字段，并核对六表内容和派生根/深度 |
| `test_content_conflict_rolls_back_new_rows_and_emits_field_report` | 同 ID 内容冲突、字段级报告、源校验和不变、新增行回滚 |
| `test_invalid_v1_edge_relation_is_rejected_before_target_creation` | 边关系异常在目标创建前拒绝 |
| `test_keyword_search_ranks_matches_after_anchor_visibility_filter` | 关键词评分排序及锚点后来源排除 |
| `test_keyword_search_isolates_siblings_and_regions_in_both_directions` | B/D/根/其他区域四个视角的知识隔离 |
| `test_conversation_executes_with_in_memory_domain_ports` | 无 SQLite 的完整对话与两次事务提交 |
| `test_service_layer_does_not_import_infrastructure` | 服务层禁止导入 ORM/基础设施 |

原迁移测试同步修正为真实 V1，并扩展为 11 项，覆盖六类同 ID 字段冲突、六表无损迁移、幂等、孤儿、失败回滚、增量升级及可选摘要扩展。

### 6. 干净副本与文档

`scripts/verify_clean.sh` 会从源码重新复制，排除密钥、数据库、依赖和构建产物，然后重新安装依赖并执行后端、迁移 CLI、构建、生产冒烟和浏览器回归。接口与迁移策略已更新至 `docs/API.md`，启动和复现命令已更新至 `README.md`。

## T1–T9 验收索引

| 验收 | 自动化证据 | 本轮结果 |
|---|---|---|
| T1 空库、创建、提问、刷新 | `test_acceptance.py::test_t1_empty_region_roundtrip_survives_reload`；Playwright 首个用例 | 通过；真实 HTTP/SQLite，user/assistant 各一条且 completed |
| T2 两层继承、摘要与预算 | `test_t2_two_level_anchor_isolation_summary_and_budget`；Playwright 两层分支 | 通过；A1/B1 可见，A2/D/其他区隔离，摘要和预算断言保留 |
| T3 非法输入与旧节点 | `test_t3_invalid_anchors_are_atomic_and_legacy_opens`；真实 V1 迁移测试 | 通过；404/422/409、无新增行、旧节点不猜继承 |
| T4 竞态、中文与失败 | `test_t4_*`；HTTP 末帧失败测试；Playwright 中断用例 | 通过；迟到流隔离、断流无 done、重复请求不双写、中文正常 |
| T5 导航与窄屏 | Playwright 桌面与 390px 用例；现有 `frontend/artifacts/T5-*` | 通过；刷新、草稿、来源、删除回退及抽屉均执行 |
| T6 图谱 | Playwright 图谱用例；现有 `frontend/artifacts/T6-graph.png` | 通过；三处同步、祖先高亮、拖拽恢复、整理及删除 |
| T7 分析与关键词 | `test_t7_*`；知识 HTTP 测试；独立关键词/隔离测试；Playwright 检索与报告路径 | 通过；去重、排序、匹配词、无结果、报告恢复和引用回跳 |
| T8 真实 V1 迁移 | `test_migration.py` 11 项；独立迁移 3 项；干净副本两次 CLI；冲突 CLI 实测 | 通过；字段/关系/冲突/回滚/源保护均验证 |
| T9 发布 | 最终 `bash scripts/verify_clean.sh`；`.github/workflows/regression.yml` | 本地通过；61 后端 + 构建 + 生产冒烟 + 5 浏览器；远端 CI 未触发 |

## 最终实际命令与结果

工作副本：

```text
cd backend && .venv/bin/python -m pytest -q
61 passed in 1.07s；退出码 0

cd frontend && npm run build
tsc && vite build 成功，463 modules；退出码 0

npm audit --omit=dev
found 0 vulnerabilities；退出码 0
```

最终干净副本 `bash scripts/verify_clean.sh`，总命令退出码 0：

```text
重新 python -m venv + pip install requirements-lock.txt
61 passed in 1.30s
真实 V1 首次 CLI 迁移：成功，退出码 0
真实 V1 重复 CLI 迁移：成功，退出码 0，所有 inserted_counts 为 0
重新 npm ci + npm run build：成功，463 modules
Production smoke passed：静态 UI、空库、真实 HTTP SSE 和请求持久化
5 passed (11.1s)：Chromium 浏览器回归
Clean-copy verification passed
```

干净副本迁移实证：

```text
source_sha256_before = bf7728313f1fe88e64f303b2b001f6e298edd9892ea0d842f6d803aae7fef51d
source_sha256_after  = bf7728313f1fe88e64f303b2b001f6e298edd9892ea0d842f6d803aae7fef51d
source_counts = target_counts = {
  regions: 1, nodes: 2, edges: 1, messages: 6,
  knowledge_points: 1, llm_cache: 1, node_summaries: 0
}
verified_fields = 92
content_consistent = true
relations_valid = true
第二次 inserted_counts 全为 0
```

额外冲突 CLI 实测：

```text
退出码 = 2
status = conflict
conflict_count = 1
messages / m2-v1 / content
source_value = 旧回答一
target_value = CLI 冲突内容
```

第一次干净副本运行中，后端、迁移和构建已通过，但新增生产冒烟脚本错误地直接在原始 SSE 文本中查找连续中文，未考虑 delta 分片，因而脚本退出 1。已改为解析并聚合 `delta` 后保持同一内容断言，第二次完整重新运行全部通过；未删除或放宽产品检查。

## 主要改动目录

```text
backend/
  domain/ports.py                 领域端口
  domain/knowledge_search.py      关键词提取与排序
  infra/migration.py              真实 V1、字段/关系校验、冲突报告和事务
  infra/db.py                     V1 保留表/字段与真实旧库增量升级
  infra/repositories.py           持久化异常适配、生成记录清理
  infra/unit_of_work.py           SQLAlchemy 事务端口
  scripts/v1_schema.sql           commit 56aa7c0 原始 DDL
  scripts/generate_v1.py          真实 V1 结构上的合成数据
  services/                       仅依赖领域端口
  tests/test_migration.py         11 项迁移回归
  tests/test_rework_regression.py 7 项独立返工回归
  tests/test_api.py               关键词 HTTP 契约
frontend/
  src/features/analysis/          当前问题检索与匹配词展示
  src/shared/                     查询 DTO 与 API
  e2e/workbench.spec.ts            浏览器检索路径
scripts/verify_clean.sh            完整干净副本验收
docs/API.md                        新查询契约和完整迁移策略
README.md                          启动、测试、迁移和模块边界
```

## 未验证范围与非阻塞警告

- **未验证真实旧数据库内容**：本轮验证范围是指定提交的真实 V1 DDL 加独立合成行，不是对任何用户真实库的试迁移。
- **未验证真实模型供应商行为**：OpenAI 兼容适配器保留，但未读取密钥、未调用真实付费模型；FakeLLM 仅替代模型边界。
- **未验证远端 CI**：工作流存在，但未发布远端或触发 GitHub Actions；实际结果来自本地 macOS / Python 3.14.6 / Chromium。
- 浏览器自动化仅覆盖 Chromium，未声称 Safari、Firefox 兼容通过。
- 完整 `npm ci` 仍报告开发依赖树 9 条审计警告（4 moderate、4 high、1 critical）；本次生产依赖审计为 0。未使用可能破坏框架的强制升级。
- Vite 有主包约 516 kB 的非阻塞体积提示和 Browserslist 数据更新时间提示；生产构建、单端口冒烟和浏览器回归均通过。

除上述明确列出的未验证范围和警告外，本轮本地验收没有遗留失败项。
