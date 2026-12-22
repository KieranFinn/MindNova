# DeepMind_Query — 系统设计宪法 v1.1

> 本文档是项目的架构约束文件。任何代码变更必须参照此文件。
> 这不是建议，是铁律。违反任何一条规则，必须在变更前向用户说明并获取豁免。

---

## §0 编号约定

| 前缀 | 含义 | 管辖范围 |
|------|------|---------|
| **F** | 前端代码层约束 | React / Zustand / Tailwind / TypeScript |
| **B** | 后端代码层约束 | FastAPI / SQLite / 服务层 |
| **C** | 跨层约束 | 前后端共同遵守的契约 |
| **T** | 测试层约束 | pytest / Vitest / CI |

跨层问题用 C 前缀。例如：API 契约变更同时影响前端调用和后端路由 → C 前缀。

---

## §1 产品身份

DeepMind_Query 是一个**知识考古工具**，不是一个笔记工具或聊天机器人。

**核心隐喻：蛛网** — 节点是思维单元，边是思维演进路径。
**用户视角：第一人称学习路径**，非第三人称知识库。
**差异化：不分析"你知道了什么"，分析"你是怎么知道的"。**

所有新功能必须问自己：**这个功能是让用户的认知路径更可见，还是只是堆了更多数据？**

---

## §2 前端架构铁律

### 规则 F1: 状态单一来源

**根源:** `DraggableKnowledgeGraph` 曾同时用 `position` state、`userPositions` ref、DOM `style` 三套系统管理图谱节点位置，导致拖拽后图谱节点和对话面板不同步。

**规则:** 任何被多个组件关心的 UI 状态（位置、显示/隐藏、选中项、加载态）必须在 `store.ts` 的 `AppState` 接口中有且仅有一个来源。组件通过 Zustand selector 读取，通过 action 修改。

**验证清单:**
- 搜索组件内 `useState` / `useRef`，确认每个都是纯组件内部状态（不被其他组件关心）
- 搜索 `el.style.*` / `element.style.*` 赋值，确认没有绕过 React 数据流
- 新增状态时，先在 `store.ts` 的 `AppState` 接口中声明字段和 action，再在组件中使用

---

### 规则 F2: 布局算法统一入口

**根源:** `DraggableKnowledgeGraph` 和 `MapViewer` 各自复制了 `layoutNode` 递归函数，布局参数硬编码在组件内。修改布局策略需要改两个文件，且两处容易不同步。

**规则:** 所有节点位置计算必须经过 `layoutEngine`（待创建的统一模块）。禁止组件内部内嵌布局逻辑，禁止硬编码节点间距、层级缩进等布局参数。

**验证清单:**
- 搜索 `position: { x:` 或 `position.x =` 出现在组件代码中 → 判定为违规
- 搜索重复的布局函数名（如 `layoutNode`）出现在不同文件 → 判定为违规
- 所有布局常量必须从 `layoutEngine` 导入，不可本地定义

---

### 规则 F3: 面板状态有限状态机

**根源:** 图谱面板的显示/隐藏/停靠/悬浮逻辑曾散布在 4 个布尔变量中，某些布尔组合无意义但代码没有阻止，导致出现"同时停靠和悬浮"等非法状态。

**规则:** 任何可拖拽/可停靠/可收起/可最大化的面板，必须用 TypeScript discriminated union 建模为有限状态机。禁止用多个独立布尔值的组合来表达面板状态。

**验证清单:**
- 搜索组件内 `&&` 连接两个布尔来判断面板模式 → 判定为违规
- 面板模式必须有单一 `type PanelMode = 'docked' | 'floating' | 'collapsed' | 'maximized'` 字段
- 面板状态的切换必须通过单个 action（如 `setGraphPanelMode`），禁止分两步设置两个布尔

---

### 规则 F4: 禁止 DOM 直接操作

**根源:** `DraggableKnowledgeGraph.handleMouseMove` 中曾直接 `el.style.left = ...` 操作 DOM，React 的虚拟 DOM 无法追踪这些修改，导致 React 重新渲染后位置跳回原点。

**规则:** 拖拽、缩放、滚动定位等所有交互必须通过 React state 驱动渲染。禁止任何 `el.style.*` 直接赋值。

**唯一例外（完整列表）:**
- 第三方非 React 库（如 React Flow 的内置拖拽）
- textarea 自动高度（使用 ref + scrollHeight 测量内容高度）

**验证清单:**
- 搜索 `element.style.` / `el.style.` / `ref.current.style.` → 判定为违规
- 拖拽交互应在 store 中有对应的 `dragState` 字段
- 如需即时视觉反馈，使用 state 更新 + React re-render，不得绕过

---

### 规则 F5: 增量更新优先

**根源:** 每次 `activeNodeId` 变化时，整个图谱的 nodes/edges 数组全量重建，200+ 节点的图谱在切换节点时卡顿 800ms。

**规则:** graph 数据变化时，优先计算差异并局部更新受影响的 nodes/edges，禁止全量重建。节点布局只在新增/删除节点时重新计算，选中态切换不应触发递归 layout。

**验证清单:**
- `activeNodeId` 变化时，检查是否触发了 nodes/edges 数组全量重建、递归 `layoutNode()` 重新执行、或 `JSON.stringify(graph)` → 判定为违规。选中态切换应仅通过 React Flow 的 `selected` 属性或独立高亮 state 实现
- 节点选中高亮应通过 React Flow 的 `selected` 属性或独立 state 管理，不重建整个图
- 新节点创建后，只对新增子树运行 layout，不重新 layout 整棵树
- **F5.2:** 对 ReactFlow 的 `setNodes` / `setEdges` 更新必须使用 updater function 形式（`setNodes(prev => ...)`），禁止直接替换数组引用，避免 ReactFlow 内部状态（选中/拖拽）丢失

---

### 规则 F6: 样式必须通过 CSS 变量驱动，禁止硬编码色值

**根源:** `rgba(212, 165, 116, ...)` 等色值散落在 15+ 个组件文件中，主题切换时极易遗漏，导致视觉不一致。

**规则:** 任何颜色、阴影、边框透明度必须使用 `:root` 或 `[data-theme]` 下的 CSS 变量。组件内联 `style={{ color: '...' }}` 只允许引用 `var(--*)`。

**验证清单:**
- 搜索 `rgba(`、`#d4a574`、`#7d9a6a`、`#c47070` 等硬编码色值 → 判定为违规
- 搜索内联 style 中没有 `var(--` 的颜色赋值 → 判定为违规
- 新增颜色必须先定义 CSS 变量，再在组件中使用

**F6.3 数据颜色 vs 样式颜色:** 业务数据中的颜色枚举（如 region 可选色板 `REGION_COLORS`）允许以 hex 形式存在，但必须在 CSS 变量集中存在对应的语义映射；组件样式层禁止直接引用这些 hex 值。

---

### 规则 F7: 组件文件不超过 400 行，单一职责

**根源:** `DraggableKnowledgeGraph.tsx` 943 行、`store.ts` 848 行、`RegionManager.tsx` 608 行。文件过大导致修改时心智负担极高。

**规则:** `.tsx` / `.ts` 文件超过 400 行必须拆分。一个文件只承担一种职责（渲染 / 布局计算 / 状态管理 / API 封装）。

**验证清单:**
- `wc -l` 检查文件行数 > 400 → 判定为违规
- 一个组件内出现 3 种以上不同职责的注释区块 → 判定为违规
- 新增逻辑时，优先提取到独立 hook 或 util，而非在现有组件中追加

---

### 规则 F8: 禁止 `any`，必须使用显式类型

**根源:** `rfInstance = useRef<any>(null)`、`changes: any[]`、`edges: any[]` 等导致 TypeScript 类型安全形同虚设。

**规则:** 代码中不允许出现 `any`。未知类型用 `unknown`，复杂结构定义 interface/type。第三方库没有类型定义时，用 `.d.ts` 声明而非 `any`。

**验证清单:**
- `grep -n "\\bany\\b" *.ts *.tsx` → 每一行都需要豁免或修复
- 函数参数、hook 返回值、组件 props 必须有显式类型注解
- vite.config.ts 的 manualChunks 每个条目必须有注释说明体积阈值和拆分理由；新增 >50KB 的依赖时必须评估是否需要新增 chunk 规则

---

### 规则 F9: API 请求统一使用 body JSON，禁止 query string 传业务数据

**根源:** `updateRegion`、`updateNode`、`createChildNode` 曾用 query string 传业务数据，而 `createRegion`、`streamMessage` 用 body JSON。混合使用导致 API 契约不清晰，且 query string 有长度限制和编码风险。

**规则:** 前后端统一：所有 POST/PATCH/PUT 请求的业务数据必须放在 JSON body 中。query string 只允许用于幂等的过滤/搜索参数。

**验证清单:**
- **前端**：搜索 `fetch(\`.*\?.*=` 且 method 为 POST/PATCH → 判定为违规
- **后端**：搜索路由 handler 中从 `request.query_params` 读取业务数据 → 判定为违规
- 搜索 `body:` 为空的 POST/PATCH 请求 → 检查是否遗漏了业务数据

---

### 规则 F10: z-index 必须来自统一层级表，禁止魔法数字

**根源:** z-index 50/60/61 散落在各组件，error toast 和 floating panel 同级导致遮挡冲突。

**规则:** 定义统一的 `Z_LAYER` 常量枚举。组件只能引用枚举值，禁止手写数字。

**验证清单:**
- 搜索 `zIndex:` 或 `z-index:` 后跟数字字面量 → 判定为违规
- 搜索 `z-` Tailwind 类（如 `z-50`）→ 检查是否有对应语义

---

## §3 后端架构铁律

### 规则 B1: 数据库访问必须通过 store.py

禁止在 route/service 中直接执行 SQL，所有数据操作必须经过 `store.py` 的函数。

**验证清单:**
- 搜索 `cursor.execute` / `conn.execute` 出现在非 `store.py` 文件 → 判定为违规
- 搜索 `from db import get_cursor` 出现在 `routes.py` / `services/*.py` → 判定为违规（仅 `store.py` 允许直接导入 db 层）
- 新增数据操作 → 必须先在 `store.py` 中声明对应方法，再在 service/route 中调用

---

### 规则 B2: 写操作响应必须足以支撑前端乐观更新

创建/更新/删除操作后，API 响应必须返回足以让前端完成乐观更新的数据，禁止只返回 `{success: true}`。

**注意：** 不要求返回"完整对象"，允许返回"节点 + 附带数据"（如 `createChildNode` 返回 `{"node": child, "matched_knowledge_points": [...]}`），只要前端能据此更新本地状态即可。

---

### 规则 B3: 后端请求方式统一

POST/PUT/PATCH 的业务数据必须放在 JSON body 中。query string 只允许用于过滤/分页参数。

> 前后端对称规则：F9 约束前端调用侧，B3 约束后端路由侧。任何一端违反即触发 C1 契约同步流程。

---

### 规则 B4: 内存缓存单例必须暴露 reset()

**根源:** `ConversationStore` 是单例，带 `_loaded` 懒加载标志和内存缓存。测试 fixture 只清空了 SQLite 表，未重置单例，导致 `test_update_region_name_validation` 等 3 个测试 flaky 失败。

**规则:** 任何持有内存缓存的单例必须暴露 `reset()` 方法。该方法必须同时清空内存状态和数据库状态，确保两者原子性归零。测试 fixture 必须在每个 case 前调用 `store.reset()`。

---

## §4 跨层约束

### 规则 C1: Request/Response Schema 变更必须同步测试

**根源:** PATCH/POST 端点从 query string 改为 Pydantic body 后，`test_api.py` 6 个测试 422 失败，直到后端审计轮才修复。

**规则:** 任何修改 Request/Response Schema 的 PR 必须同时更新对应测试文件。CI 中 pytest 失败不允许合并。测试是接口的隐性契约——接口变了，契约必须同步更新。

---

### 规则 C2: 写端点返回必须使用 Pydantic response_model 或 TypedDict

**根源:** 在丰富响应时（B2），`set_active_region` 错误引用了不存在的 `req.name`，`delete_knowledge_point` 错误返回了 `node_id` 而非 `kp_id`。Python 手工 dict 无法享受静态分析和 IDE 检查。

**规则:** 禁止在路由层手工拼接字符串 key 的 dict。写操作返回值必须声明类型（Pydantic response_model 或 TypedDict）。Python 没有编译期检查，`{"key": value}` 中 value 引用了未定义变量 → NameError 500。

**C2.1 祖父条款:** 现有路由中的手工 dict 返回值允许保留，但在下次触碰到对应端点（修改逻辑、新增字段、调试该路由）时必须同步整改为 Pydantic response_model。新写端点必须直接遵守 C2。

---

## §5 测试铁律

### 规则 T1: 测试策略分层

**前端:** 组件测试使用 mock Zustand store；纯函数/hook 使用单元测试。

**后端:** 优先使用真实 ASGI 客户端（`httpx.AsyncClient` + `ASGITransport`）+ 真实 SQLite。仅当被测代码依赖不可控的外部服务（第三方 LLM API）时允许 mock，且 mock 必须使用框架标准工具（`unittest.mock` / `pytest-mock`），禁止手写 stub 类。

**验证清单:**
- 新增 API 端点 → 检查 `test_api.py` 中是否有对应路径的测试用例
- 新增 service/store 方法 → 检查是否在测试中被调用
- 新增前端组件 → 检查是否有渲染测试

---

## §6 功能关系图

```
┌─────────────────────────────────────────────────────┐
│                  知识区 (Region)                      │
│  ┌─────────┐  ┌─────────┐  ┌─────────┐             │
│  │  Node A  │──│  Node B  │──│  Node C  │  对话树    │
│  │  (对话)  │  │  (追问)  │  │  (追问)  │             │
│  └────┬─────┘  └────┬─────┘  └────┬─────┘             │
│       │              │              │                 │
│       ▼              ▼              ▼                 │
│  ┌──────────────────────────────────────┐           │
│  │        知识提取 (extract-knowledge)    │           │
│  │        LLM 自动抽取每条对话的核心概念   │           │
│  └────────────────┬─────────────────────┘           │
│                   ▼                                   │
│  ┌──────────────────────────────────────┐           │
│  │         区域共享池 (knowledge_points) │           │
│  │  每句话一问一答积累成跨对话的知识库存    │           │
│  └───┬──────────────┬───────────────────┘           │
│      ▼              ▼                                │
│  ┌─────────┐  ┌─────────────┐                       │
│  │知识匹配  │  │  知识合并     │                       │
│  │开新话题时│  │  去重+统一    │                       │
│  │自动检索  │  │  表述        │                       │
│  └─────────┘  └─────────────┘                       │
└─────────────────────────────────────────────────────┘
                         │
                         ▼
              ┌──────────────────┐
              │  BigBang 分析     │
              │  知识结构+盲区     │
              │  +下一步建议       │
              └──────────────────┘
```

**关键数据流:**
- 对话 → 知识提取 → 共享池（单向，不可逆）
- 共享池 → 知识匹配 → 新对话 system message（注入上下文）
- 共享池 → 知识合并 → 精简后的共享池
- 整个图谱 → BigBang 分析 → 用户获得洞察

---

## §7 规则演进记录

| 版本 | 日期 | 类型 | 规则 | 内容 | 触发事件 |
|------|------|------|------|------|---------|
| v1.0 | 2026-05-02 | 新增 | F1-F5 | 初始五条前端铁律 | 从 Gas Town workspace 剥离时 review 发现系统性问题 |
| v1.0 | 2026-05-02 | 新增 | 三级评审 | 评审流程 | 确保规则执行不沦为形式主义 |
| v1.1 | 2026-05-02 | 新增 | F6-F10 | 样式/粒度/类型/API/z-index | Kimi 代码审查发现 |
| v1.1 | 2026-05-02 | 新增 | B1-B4 | 后端铁律 | Kimi 代码审查 + 后端审计 |
| v1.1 | 2026-05-02 | 新增 | C1-C2 | 跨层约束 | Schema 同步测试 / 类型安全回归 bug |
| v1.1 | 2026-05-02 | 新增 | T1 | 测试策略分层 | 前后端测试覆盖不对称 |
| v1.1 | 2026-05-02 | 新增 | F5.2 | ReactFlow updater function | patchActiveState 导致 ReactFlow 内部状态丢失 |
| v1.1 | 2026-05-02 | 新增 | F6.3 | 数据颜色 vs 样式颜色 | REGION_COLORS 边界模糊 |
| v1.1 | 2026-05-02 | 修改 | F8 | 追加 manualChunks 注释要求 | 构建配置维护性债务 |
| v1.1 | 2026-05-02 | 新增 | B4 | 内存单例 reset() | ConversationStore 测试 flaky |

---

## §8 评审等级判定

| 级别 | 触发条件 | 流程 |
|------|---------|------|
| **L0 — 免评审** | 纯文字修改、颜色/间距微调、依赖版本升级、注释 | 直接动手，完成后告知做了什么 |
| **L1 — 轻评审** | 改动 ≤2 文件、无新状态、无新 API、无布局变更 | 读 DESIGN.md → 自查 §2-§5 全部规则 → 输出一句话合规声明 → 直接实现，commit 标 `[L1]` |
| **L2 — 完整评审** | 新组件、新 API 端点、新增 Zustand 字段、布局/面板交互变更、重构已有大文件 | 完整四步流程（加载 feature-design-gate skill），输出设计草案，等用户确认后才能动手 |

**级别快速判定（三个问题）:**
1. 这个改动会引入新的 Zustand state 字段吗？
2. 这个改动会影响图谱布局或面板模式吗？
3. 这个改动是否涉及重构已有组件（拆分、重命名、迁移逻辑到 store/hook）？

三个都是 No → L1。任意一个是 Yes → L2。

**大文件自动 L2 名单：** 任何对 `DraggableKnowledgeGraph.tsx`、`store.ts`、`MapViewer.tsx`、`RegionManager.tsx` 的修改自动触发 L2。

---

*本文件随项目演进。每次发现新的系统性问题，在此追加规则，并在 §7 记录触发事件。*
