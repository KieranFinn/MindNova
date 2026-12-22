# DeepMind Query · Hybrid

一个问题，两条独立路径。FastAPI + SQLite + React 的单体分支探索工作台。默认使用确定性 FakeLLM，完全离线；保留 OpenAI 兼容的真实流式模型适配器。

## 启动

要求：Python 3.14、Node.js 22+、npm。无需外部数据库或 API Key。

```bash
# 后端：在本项目根目录执行
python3 -m venv backend/.venv
backend/.venv/bin/pip install -r backend/requirements-lock.txt
cd backend
.venv/bin/uvicorn app.main:app --reload --port 8000
```

另开终端启动前端：

```bash
cd frontend
npm ci
npm run dev
```

打开 http://127.0.0.1:5173 。首次启动自动创建空库 `data/deep_mind.db`，测试不会使用该库。

### 单端口生产模式

```bash
cd frontend && npm ci && npm run build
cd ../backend && ../backend/.venv/bin/uvicorn app.main:app --host 127.0.0.1 --port 8000
```

打开 http://127.0.0.1:8000 。后端在启动时挂载 `frontend/dist`；重新构建后重启后端。

## 模型切换

默认 `LLM_PROVIDER=fake`，不会访问网络或产生模型费用。FakeLLM 的真实流式输出由输入确定性生成，仅替代模型边界，HTTP、SSE、SQLite、图谱和分析流程均真实执行。

真实模型由用户自行配置，本项目不包含也不读取其他项目的密钥：

```bash
cd backend
cp .env.example .env
# 在本地 .env 中设置：
# LLM_PROVIDER=openai
# OPENAI_API_KEY=你的本地密钥
# OPENAI_BASE_URL=https://api.deepseek.com/v1
# DEFAULT_LLM_MODEL=deepseek-chat
```

重启后端生效。真实模式未配置密钥时会明确报错，不会静默回退或伪造成功。OpenAI 兼容适配器位于 `backend/infra/llm_client.py`。

## 功能

- 区域创建、搜索、重命名和删除确认；节点选择按区域恢复。
- 从指定完整回答创建分支，历史只作为模型上下文，不复制聊天气泡。
- 两层及更深层锚点继承、兄弟和跨区隔离、摘要边界与 token 预算。
- 每节点独立草稿、请求 ID、流和错误；断流不落完成状态，可原请求重试。
- 可折叠节点树、面包屑、来源回跳、子树影响数及删除后有效回退。
- `@xyflow/react` 图谱：三处选择同步、祖先高亮、双击聚焦、拖动保存、重新整理。
- 追问建议一键建分支并发送；知识卡以来源消息去重，支持按当前问题做关键词排序，并严格按分支锚点和区域过滤。
- BigBang 流式进度、来源校验、最近有效报告恢复及引用回跳。
- 390px 窄屏左右抽屉；空态、加载、失败和重试分别反馈。

## 测试

```bash
# 后端：原始兼容 + T1–T4/T7/T8 + HTTP + 独立返工回归
cd backend
.venv/bin/python -m pytest

# 前端生产构建
cd ../frontend
npm ci
npm run build

# 浏览器：自动重建独立 data/e2e.db，启动 FastAPI 与 Vite
npx playwright install chromium
npm run test:e2e

# 干净副本全流程：重新复制、安装、迁移、构建、生产冒烟和回归
cd ..
bash scripts/verify_clean.sh
```

浏览器证据输出到 `frontend/artifacts/`；失败截图和 trace 输出到 `frontend/test-results/`。测试仅使用 FakeLLM 和临时/合成数据库。

## 迁移与恢复

生成合成 V1 源库并只读导入独立新库：

```bash
cd backend
.venv/bin/python -m scripts.generate_v1 --output /tmp/deep-mind-v1.db
.venv/bin/python -m infra.migration --source /tmp/deep-mind-v1.db --target /tmp/deep-mind-target.db
```

`backend/scripts/v1_schema.sql` 是指定提交 `56aa7c0` 的真实 V1 建表/索引 DDL，合成数据只建立在这份旧结构上。命令输出源库前后 SHA-256、源/目标各表行数、逐字段与关系校验、实际插入数及冲突列表。缺失的根引用和深度由父链确定性推导；`edges/knowledge_points/llm_cache` 原样保留。相同内容的重复执行不会重复插入；同 ID 不同内容以退出码 2 输出 JSON 冲突报告；孤儿拒绝，写入异常回滚。旧子节点标记 `legacy_unanchored`，不会猜测继承锚点。完整策略见 `docs/API.md` 与 `backend/infra/migration.py`。

知识卡查询可附加 `?query=当前问题&limit=20`（`q` 为别名），返回 `score/matchedKeywords` 并按相关性排序；不带查询参数时保持原列表行为。

备份和恢复：

```bash
bash scripts/backup_db.sh data/deep_mind.db /tmp/deep-mind-backup.db
bash scripts/restore_db.sh /tmp/deep-mind-backup.db data/deep_mind.db
```

恢复前自动校验备份并保留目标的前版本。请只在停止后端写流量后恢复。未对任何真实旧库执行迁移。

## 模块边界

- `backend/web`：校验、camelCase DTO、SSE 和 HTTP 错误。
- `backend/services`：区域、节点、对话、上下文、布局和分析用例。
- `backend/domain`：实体、值对象及仓储/事务/事件/LLM 端口；`backend/infra`：SQLite 仓储、事务适配、迁移、事件和模型实现。
- `backend/services` 只依赖领域端口，不直接引用 SQLAlchemy 或基础设施；`backend/app/deps.py` 负责唯一运行时装配。
- `frontend/src/shared`：唯一 fetch/SSE 封装和仅含选择面板的 Zustand 状态。
- `frontend/src/features/{region,conversation,graph,analysis}`：功能组件；节点按 ID 索引，路径由 `parentId` 推导。

接口和兼容差异见 `docs/API.md`，实际验收记录见 `DEVELOPMENT_REPORT.md`。
