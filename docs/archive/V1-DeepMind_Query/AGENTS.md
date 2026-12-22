# Agent Instructions

This is the DeepMind_Query project — a knowledge spider web LLM conversation UI.

## 任务执行流程（必须遵守）

当用户提出前端功能需求时，**禁止立即写代码**。必须按评审等级执行：

### 评审等级判定

问自己三个问题：
1. 这个改动会引入新的 Zustand state 字段吗？
2. 这个改动会影响图谱布局或面板模式吗？
3. 这个改动是否涉及重构已有组件（拆分、重命名、迁移逻辑到 store/hook/独立文件）？

| 级别 | 条件 | 流程 |
|------|------|------|
| **L0** | 纯文字/颜色/间距/注释/依赖升级 | 直接动手，完成后告知 |
| **L1** | 改动 ≤2 文件、三个问题都是 No | 读 DESIGN.md → 自查 §2-§4 铁律 → 确认不违规 → 输出合规声明 → 直接实现，commit 标 `[L1]` |
| **L2** | 新组件/新API/新状态/布局变更 | 加载 feature-design-gate skill 执行完整评审流程，等用户确认后动手 |

### L2 完整评审流程

加载并执行 `feature-design-gate` skill。
该 skill 会执行以下步骤：读取 DESIGN.md → 判定等级 → 冲突扫描 → 输出设计草案 → 等待确认。

**本文件不再重复 skill 内容。** 如有冲突，以 skill 文档为准。

---

## Quick Reference

```bash
# Backend
cd backend
pip install -r requirements.txt
uvicorn main:app --reload --port 8000
pytest tests/ -v

# Frontend
cd frontend
npm install
npm run dev
npm run build
```

## Session Completion

**When ending a work session**, complete ALL steps:

0. **架构合规回检** — 对照 DESIGN.md §2-§5 逐条检查本次变更：
   - F1：搜索 `useState` / `useRef` 管理全局数据
   - F2：搜索 `layoutNode` / `position: { x:` 内嵌布局逻辑
   - F3：搜索 `&&` 连接布尔判断面板模式
   - F4：搜索 `el.style.*` / `ref.current.style.*` DOM 操作
   - F5：搜索 `loadGraph()` / `JSON.stringify(graph)` 在不该调用的地方被触发；ReactFlow setNodes 是否用了 updater function
   - F6：搜索硬编码色值 `rgba(` / `#d4a574`；数据颜色是否有 CSS 变量映射
   - F7：检查新增文件行数是否 ≤400
   - F8：搜索 `any` 类型使用；manualChunks 是否有注释
   - F9：检查 POST/PATCH 前后端是否误用 query string
   - F10：搜索 `zIndex:` 魔法数字
   - B1：是否在 route/service 中直接执行了 SQL
   - B2：写操作是否返回了足以支撑乐观更新的数据
   - B4：内存单例是否暴露了 reset()
   - C1：修改 Request/Response Schema 是否同步更新了测试
   - C2：写端点返回值是否用了 Pydantic model（非手工 dict）
   - T1：新增代码是否有对应测试
   如有违规，commit message 标 `[ARCH-DEBT]` 并说明原因；如无违规，标 `[ARCH-CLEAN]`。

1. **Run quality gates** — tests, linters, builds
2. **Commit and push**:
   ```bash
   git add -A
   git commit -m "descriptive message"
   git push
   git status  # MUST show "up to date with origin"
   ```
3. **Clean up** — clear stashes, prune remote branches

---

## 轻量约定（useEffect 约束）

以下行为不需要写入 DESIGN.md 铁律，但 agent 应自觉遵守：

- **禁止在 useEffect 中直接修改另一个组件关心的 store 字段** — useEffect 应该只读取或触发 action，不直接 set state
- **禁止在 useEffect 中发起非幂等的 POST 请求** — 非幂等操作（创建、删除）必须由用户交互触发，而非组件挂载/更新时自动执行
- **useEffect 依赖数组必须完整** — 禁止为了"减少渲染"而遗漏依赖，遗漏的依赖是 bug 的温床

## Architecture

- **Backend**: FastAPI → services/ → store.py → SQLite
- **Frontend**: Zustand store → api.ts → backend SSE
- **Shared**: TypeScript types mirror Pydantic models

## Conventions

- Python: type hints, async/await for I/O, Pydantic for validation
- TypeScript: strict types, Zustand for state, components in src/components/
- API: all responses use `{error, code}` format for errors
- Tests: pytest for backend
