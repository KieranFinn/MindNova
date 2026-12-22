# DeepMind_Query 全面重构开发方案

> 版本：v1.0  
> 目标：在保留「知识蛛网」核心产品身份的前提下，通过重新编排架构，把系统改造成高内聚、低耦合、易扩展、易测试的现代全栈应用。

---

## 1. 重构背景与目标

### 1.1 为什么要重构

当前系统已实现核心功能，但随着功能叠加，出现以下结构性问题：

- **前端状态膨胀**：`store.ts` 超过 800 行，`DraggableKnowledgeGraph.tsx` 接近 1000 行，职责混杂。
- **布局与渲染耦合**：图谱布局逻辑散落在多个组件，DOM 操作与 React state 混合。
- **后端边界模糊**：路由层、服务层、存储层职责交叉，业务逻辑与持久化细节混合。
- **测试困难**：模块间依赖具体实现，Mock 成本高，核心领域逻辑缺乏单元测试。
- **扩展受限**：新增一个「分析类型」或「图谱交互模式」需要改多个文件，容易遗漏。

### 1.2 重构目标

| 维度 | 现状 | 目标 |
|------|------|------|
| 内聚性 | 一个文件承担 3+ 职责 | 单一文件单一职责，按领域/功能拆分 |
| 耦合性 | 组件直接依赖具体实现 | 依赖抽象/契约，模块间通过接口交互 |
| 可测试性 | 集成测试为主，单元测试难写 | 领域逻辑 100% 单元可测 |
| 可扩展性 | 新增功能改动面广 | 新增功能以「插件/模块」形式接入 |
| 可维护性 | 大量魔法数字、硬编码 | 配置化、类型驱动、契约先行 |

### 1.3 重构原则

1. **知识考古工具**的产品身份不变。
2. **蛛网隐喻**不变：节点 = 思维单元，边 = 思维演进。
3. **契约优先**：所有 API、事件、状态接口先定义，再实现。
4. **领域驱动**：用领域模型统领技术实现，而非用数据库表结构反推业务。
5. **增量可交付**：重构按阶段发布，每阶段系统可用。
6. **数据无损**：老用户数据必须完整迁移。

---

## 2. 目标架构总览

### 2.1 架构风格

采用 **Clean Architecture（整洁架构）+ Modular Monolith（模块化单体）+ 轻量事件驱动**。

- **Clean Architecture**：把业务逻辑与框架、数据库、UI 解耦。
- **Modular Monolith**：按业务领域拆分为独立模块，模块内高内聚，模块间通过接口通信。
- **轻量事件驱动**：用内存事件总线解耦副作用（分析、缓存失效、知识提取），无外部消息中间件。

### 2.2 分层架构

```
┌─────────────────────────────────────────────────────────────┐
│                        表现层 (Presentation)                  │
│  Web UI (React)  │  API (REST/SSE)                          │
├─────────────────────────────────────────────────────────────┤
│                        应用层 (Application)                   │
│  Use Cases / Commands / Queries / DTOs / Event Handlers      │
├─────────────────────────────────────────────────────────────┤
│                        领域层 (Domain)                        │
│  Entities │ Value Objects │ Domain Services │ Domain Events   │
├─────────────────────────────────────────────────────────────┤
│                        基础设施层 (Infrastructure)            │
│  Repositories │ LLM Client │ Cache │ Config                  │
└─────────────────────────────────────────────────────────────┘
```

**依赖规则**：外层可依赖内层，内层不可依赖外层。依赖通过接口（Port）注入。

### 2.3 模块划分（后端）

```
backend/
├── app/                          # 应用入口、依赖注入容器、生命周期
├── modules/                      # 业务模块（每个模块是一个独立包）
│   ├── region/                   # 知识区域管理
│   ├── graph/                    # 节点、边、图谱结构
│   ├── conversation/             # 消息、会话、流式对话
│   ├── knowledge/                # 知识点提取、匹配、合并
│   ├── analysis/                 # BigBang 分析、FollowUp 建议
│   └── llm/                      # LLM 调用、缓存、限流、提示词
├── shared/                       # 共享内核
│   ├── domain/                   # 通用值对象、实体基类、事件基类
│   ├── application/              # 通用 Command/Query/Event 总线
│   └── infrastructure/           # 通用基础设施（DB、Cache、Config）
├── tests/                        # 测试
└── main.py                       # 启动入口
```

### 2.4 模块划分（前端）

```
frontend/src/
├── app/                          # 应用壳：路由、主题、错误边界、全局布局
├── features/                     # 按功能拆分（每个 feature 是一个业务单元）
│   ├── region/
│   ├── graph/
│   ├── conversation/
│   ├── knowledge/
│   ├── analysis/
│   └── layout/
├── entities/                     # 领域实体类型与纯函数（不依赖框架）
├── shared/                       # 共享基础设施
│   ├── api/                      # HTTP / SSE 客户端
│   ├── ui/                       # 通用 UI 组件库
│   ├── lib/                      # 纯工具函数
│   └── config/
├── stores/                       # 全局状态（按领域 slice）
└── main.tsx
```

---

## 3. 领域模型设计

### 3.1 核心领域对象

```typescript
// Region 知识区域
interface Region {
  id: RegionId;
  name: string;
  description?: string;
  color: Color;
  rootNodeId: NodeId;
  knowledgePoints: KnowledgePointId[];
  createdAt: Date;
  updatedAt: Date;
}

// Node 思维节点（一次会话）
interface Node {
  id: NodeId;
  regionId: RegionId;
  parentId?: NodeId;              // 根节点为空
  title: string;
  summary?: string;               // 用于向上继承的摘要
  depth: number;
  position: Position2D;           // 视图坐标（UI 层，但属于领域值对象）
  metadata: NodeMetadata;
  createdAt: Date;
}

// Edge 思维演进路径
interface Edge {
  id: EdgeId;
  sourceId: NodeId;
  targetId: NodeId;
  label?: string;                 // 可选：追问方向标签
}

// Message 消息
interface Message {
  id: MessageId;
  nodeId: NodeId;
  role: 'user' | 'assistant' | 'system';
  content: string;
  thinking?: string;              // 推理过程
  tokens?: TokenUsage;
  createdAt: Date;
}

// KnowledgePoint 知识点
interface KnowledgePoint {
  id: KnowledgePointId;
  regionId: RegionId;
  sourceNodeId: NodeId;
  content: string;
  embedding?: number[];           // 可选语义向量
  mergedInto?: KnowledgePointId;  // 合并指向
  createdAt: Date;
}
```

### 3.2 聚合根与不变量

| 聚合根 | 包含实体 | 业务不变量 |
|--------|----------|------------|
| Region | Graph（Nodes + Edges）、KnowledgePoints | 一个 Region 有且仅有一个根节点；KnowledgePoint 属于 Region |
| Node | Messages | 子节点必须属于同一 Region；节点深度 = 父节点深度 + 1 |
| Conversation | Messages | 消息必须按时间顺序排列；首条必须是 user 或 system |
| KnowledgePoint | （自身） | content 不能为空；同一 Region 内相似度过高必须合并 |

### 3.3 领域事件

```typescript
type DomainEvent =
  | { type: 'RegionCreated'; regionId: RegionId }
  | { type: 'NodeCreated'; nodeId: NodeId; parentId?: NodeId }
  | { type: 'MessageAppended'; nodeId: NodeId; messageId: MessageId }
  | { type: 'KnowledgeExtracted'; regionId: RegionId; points: KnowledgePointId[] }
  | { type: 'AnalysisRequested'; regionId: RegionId; analysisType: string }
  | { type: 'GraphLayoutChanged'; regionId: RegionId };
```

事件由应用层发布后，由对应模块的事件处理器消费，避免直接在业务逻辑中处理副作用。

---

## 4. 后端架构设计

### 4.1 模块内部结构

每个业务模块遵循统一结构：

```
modules/<module>/
├── domain/                 # 实体、值对象、领域服务、领域事件
│   ├── entities.py
│   ├── value_objects.py
│   ├── events.py
│   └── services.py
├── application/            # 用例、命令、查询、DTO
│   ├── commands.py
│   ├── queries.py
│   ├── dto.py
│   └── handlers.py
├── infrastructure/         # 模块级基础设施
│   ├── repository.py
│   └── mapper.py
├── interface/              # 对外接口（API 路由、事件订阅）
│   ├── http.py
│   └── subscribers.py
└── tests/
```

### 4.2 端口与适配器

```python
# 端口：由领域/应用层定义
class GraphRepository(Protocol):
    async def get_region_graph(self, region_id: RegionId) -> Graph: ...
    async def add_node(self, node: Node) -> Node: ...
    async def add_edge(self, edge: Edge) -> Edge: ...

class LLMClient(Protocol):
    async def chat(self, messages: list[Message], options: LLMOptions) -> AsyncIterator[LLMChunk]: ...

class EventBus(Protocol):
    async def publish(self, event: DomainEvent) -> None: ...

# 适配器：由基础设施层实现
class SQLiteGraphRepository(GraphRepository): ...
class MinimaxLLMClient(LLMClient): ...
class CompatLLMClient(LLMClient): ...
class InMemoryEventBus(EventBus): ...  # 单机内存实现，无需外部依赖
```

### 4.3 依赖注入容器

```python
# app/container.py
@dataclass(frozen=True)
class Container:
    graph_repo: GraphRepository
    message_repo: MessageRepository
    knowledge_repo: KnowledgeRepository
    llm_client: LLMClient
    event_bus: EventBus
    cache: Cache

# 在 lifespan 中组装
async def build_container(config: Config) -> Container:
    db = SQLiteConnectionPool(config.database_url)
    event_bus = InMemoryEventBus()
    return Container(
        graph_repo=SQLiteGraphRepository(db, event_bus),
        message_repo=SQLiteMessageRepository(db, event_bus),
        knowledge_repo=SQLiteKnowledgeRepository(db, event_bus),
        llm_client=LLMClientFactory.create(config.default_provider),
        event_bus=event_bus,
        cache=SQLiteCache(db),
    )
```

### 4.4 API 设计

采用 **Resource + Action** 风格，统一使用 JSON body：

```
POST   /api/v1/regions                 # 创建 Region
GET    /api/v1/regions                 # 列出 Region
GET    /api/v1/regions/{id}            # 获取 Region 详情
PATCH  /api/v1/regions/{id}            # 更新 Region
DELETE /api/v1/regions/{id}            # 删除 Region

GET    /api/v1/regions/{id}/graph      # 获取图谱
POST   /api/v1/nodes                   # 创建节点（含子节点）
GET    /api/v1/nodes/{id}              # 获取节点
PATCH  /api/v1/nodes/{id}              # 更新节点（标题、位置等）
DELETE /api/v1/nodes/{id}              # 删除节点（级联）

POST   /api/v1/nodes/{id}/messages     # 发送消息（SSE 流式返回）
GET    /api/v1/nodes/{id}/messages     # 获取消息列表

POST   /api/v1/regions/{id}/knowledge/extract   # 提取知识点
POST   /api/v1/regions/{id}/knowledge/match     # 匹配知识点
POST   /api/v1/regions/{id}/knowledge/merge     # 合并知识点
GET    /api/v1/regions/{id}/knowledge           # 列出知识点

POST   /api/v1/regions/{id}/analysis/bigbang    # BigBang 分析（SSE）
POST   /api/v1/nodes/{id}/follow-ups            # 生成追问建议
```

### 4.5 LLM 模块设计

```python
modules/llm/
├── domain/
│   ├── model.py              # Provider, Model, Message, LLMOptions
│   └── events.py             # LLMRequestStarted, LLMChunkReceived
├── application/
│   ├── chat_use_case.py      # 统一聊天入口
│   ├── cache_use_case.py     # 缓存读写
│   └── prompt_service.py     # 提示词模板管理
├── infrastructure/
│   ├── providers/
│   │   ├── minimax.py
│   │   └── compat.py
│   ├── cache/
│   │   └── sqlite_cache.py
│   └── prompts/
│       ├── extraction.j2
│       ├── bigbang.j2
│       └── followup.j2
```

提示词使用 Jinja2 模板，按场景分类，支持版本管理和 A/B 测试。

---

## 5. 前端架构设计

### 5.1 Feature-Based 组织

每个 feature 包含自己的 API、状态、组件、业务逻辑：

```
features/graph/
├── api/                    # 图谱相关 API 调用
├── model/                  # 图谱领域逻辑（纯函数）
├── store/                  # 图谱相关 Zustand slice
├── ui/
│   ├── GraphPanel.tsx      # 面板容器
│   ├── GraphCanvas.tsx     # React Flow 画布
│   ├── NodeCard.tsx        # 节点组件
│   └── EdgeLabel.tsx       # 边标签
├── hooks/
│   ├── useGraphLayout.ts
│   └── useNodeSelection.ts
└── index.ts                # 对外导出
```

### 5.2 状态管理

采用 **Zustand + 领域切片（Domain Slices）**：

```typescript
// stores/index.ts
export const useAppStore = create<AppState>()(
  persist(
    combineSlices(
      regionSlice,
      graphSlice,
      conversationSlice,
      knowledgeSlice,
      analysisSlice,
      uiSlice,
    ),
    { name: 'deepmind-query-storage', partialize: ... }
  )
);
```

每个 slice 只管理自己领域的 state + action，禁止跨 slice 直接修改其他 slice 状态。

### 5.3 布局引擎

把布局逻辑提取为独立的纯函数库：

```typescript
// features/graph/model/layoutEngine.ts
export interface LayoutEngine {
  computeTreeLayout(nodes: Node[], edges: Edge[], options: LayoutOptions): PositionedNode[];
  computeDagreLayout(nodes: Node[], edges: Edge[], options: LayoutOptions): PositionedNode[];
  applyActivePathHighlight(nodes: Node[], activeNodeId: NodeId): Node[];
  applyKnowledgeOverlay(nodes: Node[], knowledgePoints: KnowledgePoint[]): OverlayNode[];
}
```

所有位置计算必须走 `layoutEngine`，组件只消费结果。

### 5.4 面板状态机

```typescript
// features/graph/model/panelMode.ts
type PanelMode =
  | { type: 'docked'; width: number }
  | { type: 'floating'; x: number; y: number; width: number; height: number }
  | { type: 'collapsed' }
  | { type: 'maximized' };

const transition = (mode: PanelMode, action: PanelAction): PanelMode => { ... };
```

禁止用多个布尔值组合表示面板状态。

### 5.5 流式消息处理

```typescript
// features/conversation/model/streaming.ts
export function createMessageStream(): {
  appendChunk: (chunk: string) => void;
  finalize: () => Message;
  subscribe: (cb: (text: string) => void) => () => void;
} { ... }
```

SSE 解析与 UI 渲染解耦，消息在 domain 层累积，UI 只订阅渲染。

---

## 6. 关键功能模块设计

### 6.1 分支对话（Conversation）

```
[用户输入] → CreateMessageCommand
              → 构建上下文（祖先摘要 + 知识点）
              → LLM Chat Use Case（流式）
              → 持久化消息
              → 发布 MessageAppended 事件
              → 可选触发 KnowledgeExtracted 事件
```

### 6.2 知识图谱（Graph）

```
[创建子节点] → CreateNodeCommand
                → 验证父节点存在、同 Region
                → 创建 Node + Edge
                → 自动计算初始位置
                → 发布 NodeCreated 事件
                → 返回完整子树信息
```

### 6.3 知识点系统（Knowledge）

```
[提取] → ExtractKnowledgeCommand
          → 读取节点消息历史
          → LLM 提取知识点
          → 去重/合并
          → 保存到 KnowledgeRepository
          → 发布 KnowledgeExtracted 事件

[匹配] → MatchKnowledgeQuery
          → 对当前问题向量化或关键字匹配
          → 返回 Top-K 相关知识点
```

### 6.4 BigBang 分析（Analysis）

```
[请求分析] → BigBangAnalysisCommand
              → 读取 Region 全图（节点、边、消息头尾）
              → 构建 AnalysisContext
              → LLM 流式分析
              → 返回结构化报告
```

分析报告结构：

```typescript
interface BigBangReport {
  summary: string;
  patterns: LearningPattern[];
  blindSpots: BlindSpot[];
  nextSteps: NextStep[];
  denseAreas: NodeId[];
  sparseAreas: NodeId[];
}
```

---

## 7. 技术栈选型

### 7.1 后端

| 用途 | 选型 | 理由 |
|------|------|------|
| Web 框架 | FastAPI + Pydantic v2 | 团队熟悉，类型驱动，自动生成 OpenAPI |
| 数据库 | SQLite（WAL 模式） | 零配置、单文件、个人场景完全够用 |
| ORM/映射 | SQLModel 或手写 Repository + SQLAlchemy Core | 类型安全，避免过度 ORM 抽象 |
| 依赖注入 | 自定义 Container + Protocol | 简单、无框架依赖、易测试 |
| 事件总线 | 内存 EventBus | 零外部依赖，个人场景够用 |
| 缓存 | 内置 SQLite Cache | 与数据库统一，无需额外服务 |
| 测试 | pytest + pytest-asyncio + factory-boy | 异步友好，数据工厂 |
| 文档 | OpenAPI + Redoc | API 契约可视化 |

### 7.2 前端

| 用途 | 选型 | 理由 |
|------|------|------|
| 框架 | React 18 + TypeScript | 保留技术栈，类型安全 |
| 构建 | Vite | 快速，生态成熟 |
| 状态管理 | Zustand + combineSlices | 轻量，模块化 |
| 路由 | React Router v6 | 支持 URL 状态同步 |
| 图谱 | React Flow + dagre | 保留现有能力 |
| 样式 | Tailwind CSS + CSS Variables | 主题化、一致 |
| Markdown | react-markdown + remark/rehype 插件 | 保留数学公式与高亮 |
| 测试 | Vitest + React Testing Library + MSW | 单元/集成测试 |
| 表单 | React Hook Form + Zod | 类型安全表单验证 |

---

## 8. 数据迁移策略

### 8.1 迁移原则

- **零数据丢失**：所有 Region、Node、Edge、Message、KnowledgePoint 必须完整迁移。
- **可回滚**：保留原数据库备份，迁移失败可回退。
- **在线/离线可选**：V1 支持离线迁移（导出 → 转换 → 导入）。

### 8.2 迁移步骤

```
1. 导出旧 SQLite 数据为 JSON/CSV
2. 运行 Schema Validator，检查数据一致性
3. 按新领域模型转换数据
4. 写入新的 SQLite 数据库文件
5. 启用 WAL 模式与外键约束
6. 运行一致性校验脚本
7. 启动新服务并冒烟测试
```

### 8.3 迁移工具

```
scripts/migration/
├── export_v0.py
├── transform.py
├── import_v1.py
└── verify.py
```

---

## 9. 测试策略

### 9.1 测试金字塔

```
        /\
       /  \    E2E（关键路径）
      /----\   Playwright / Cypress
     /      \
    /--------\  集成测试（API + DB）
   /          \  pytest + TestClient
  /------------\ 单元测试（领域逻辑）
 /              \ pytest / Vitest
/----------------\
```

### 9.2 测试重点

| 层级 | 覆盖内容 |
|------|----------|
| 单元测试 | 领域对象行为、布局算法、提示词渲染、状态 reducer |
| 集成测试 | API 端点、Repository + DB、LLM Client + Cache |
| E2E | 创建 Region → 发送消息 → 创建子节点 → 查看图谱 → BigBang 分析 |

### 9.3 测试纪律

- 核心领域逻辑测试覆盖率 ≥ 80%。
- 每个 API 端点至少一个 happy path 和一个 error path 测试。
- 新增功能必须伴随测试。
- CI 失败禁止合并。

---

## 10. 实施路线图

### 阶段 0：基础准备（2 周）

- [ ] 梳理现有功能清单与 API 契约
- [ ] 确定新数据库 Schema
- [ ] 搭建新项目骨架（backend/frontend/tests）
- [ ] 定义共享类型（OpenAPI / JSON Schema）
- [ ] 配置 CI/CD、Lint、TypeCheck

### 阶段 1：领域层与基础设施（3 周）

- [ ] 实现核心领域模型（Region/Node/Edge/Message/KnowledgePoint）
- [ ] 实现 Repository Port + SQLite Adapter
- [ ] 实现依赖注入容器
- [ ] 实现事件总线
- [ ] 编写领域层单元测试

### 阶段 2：应用层与 API（3 周）

- [ ] 实现 Region / Graph / Node 用例
- [ ] 实现 Conversation 用例（含流式 SSE）
- [ ] 实现 LLM 模块（Provider + Cache + Prompts）
- [ ] 实现 API 路由与 DTO
- [ ] API 集成测试

### 阶段 3：前端骨架与核心页面（3 周）

- [ ] 搭建 Feature-Based 项目结构
- [ ] 实现 Zustand slices
- [ ] 实现 RegionManager、ConversationPanel
- [ ] 实现 GraphPanel + layoutEngine
- [ ] 实现主题、布局、全局错误处理

### 阶段 4：高级功能（3 周）

- [ ] 知识点提取/匹配/合并
- [ ] BigBang 分析
- [ ] FollowUp 建议
- [ ] MapViewer、面板状态机、自动布局

### 阶段 5：数据迁移与优化（2 周）

- [ ] 编写并验证数据迁移脚本
- [ ] 性能优化（图谱懒加载、消息分页）
- [ ] 端到端测试

### 阶段 6：验收与上线（1 周）

- [ ] 功能对照清单验收
- [ ] 数据迁移演练
- [ ] 本地/Docker 部署验证

**总工期预估：约 15 周（3.5 个月）**，个人开发可适当压缩。

---

## 11. 风险与应对

| 风险 | 影响 | 应对策略 |
|------|------|----------|
| 重构周期过长导致士气低落 | 高 | 分阶段交付，每阶段都有可运行的 Demo |
| 数据迁移失败 | 高 | 多次演练，保留备份，提供回滚方案 |
| LLM 提示词在新架构下效果下降 | 中 | 建立提示词版本管理和效果回归测试 |
| 新架构过度设计 | 中 | 坚持「够用即可」，只做个人单机版，不提前考虑分布式 |
| 前端状态拆分后性能问题 | 中 | 用 selector 精确订阅，避免不必要重渲染 |
| 团队学习成本 | 中 | 编写架构指南，Code Review 中持续对齐 |

---

## 12. 验收标准

1. **功能等价**：新系统覆盖旧系统全部核心功能。
2. **数据完整**：迁移后数据 100% 可访问，无丢失。
3. **架构合规**：
   - 后端无跨层直接依赖。
   - 前端无 >400 行文件（除自动生成的）。
   - 所有状态有单一来源。
   - 布局计算集中在 `layoutEngine`。
4. **测试覆盖**：核心领域逻辑 ≥ 80%，API 集成测试 ≥ 60%。
5. **性能**：200 节点图谱切换 active node 卡顿 < 100ms。
6. **可部署**：提供 Dockerfile 本地构建，可选 docker-compose 一键启动。

---

## 13. 附录

### 13.1 新旧结构对照

| 旧文件 | 新位置 |
|--------|--------|
| `backend/main.py` | `backend/app/main.py` |
| `backend/routes.py` | `backend/modules/*/interface/http.py` |
| `backend/store.py` | `backend/modules/*/infrastructure/repository.py` |
| `backend/services/llm_service.py` | `backend/modules/llm/application/chat_use_case.py` |
| `backend/services/session_service.py` | `backend/modules/conversation/application/build_context.py` |
| `frontend/src/store.ts` | `frontend/src/stores/slices/*.ts` |
| `frontend/src/components/DraggableKnowledgeGraph.tsx` | `frontend/src/features/graph/ui/*.tsx` |
| `frontend/src/layout/layoutEngine.ts` | `frontend/src/features/graph/model/layoutEngine.ts` |

### 13.2 待决策事项

- [ ] 是否引入 sqlite-vec 扩展做知识点语义匹配？
- [ ] 是否保留 MiniMax 作为默认模型，还是迁移到 Compat/OpenAI？

---

*本方案为重构第一版，后续可在实施过程中根据反馈细化各模块的接口与实现。*
