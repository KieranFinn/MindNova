# DeepMind_Query 增量模块开发策略

> 目标：按模块独立交付，每个模块开发完成即可独立使用，模块之间通过明确接口逐步耦合。

---

## 1. 开发哲学调整

原方案是**按技术层分阶段**（先后端领域层、再 API、再前端），这种方式的问题是：
- 前期看不到完整可用的功能。
- 容易在最后整合时才发现模块间耦合问题。
- 改动成本随时间指数增长。

新策略改为**按业务模块纵向开发**：

```
模块 A：Region + Conversation（可独立使用的基础对话）
   ↓ 明确 A 的对外接口
模块 B：Graph + Branching（在 A 基础上增加分支与图谱）
   ↓ 明确 A-B 耦合点
模块 C：Knowledge + Analysis（在 A+B 基础上增加智能分析）
   ↓ 明确 A-B-C 依赖关系
```

每个模块：**后端 + 前端 + 数据模型 + 测试 + 文档**，全部完成后再进入下一个。

---

## 2. 模块划分

### 模块 A：核心对话（Core Conversation）

**产品价值**：用户可以创建一个知识区域，并在其中与 LLM 连续对话。

**包含内容**：
- Region 管理（创建、列表、删除）
- 每个 Region 自动创建一个 root Node
- 在 root Node 下进行多轮对话
- 消息持久化到 SQLite
- 基础对话 UI（消息列表、输入框、流式输出）

**此时不做的**：
- 不实现分支对话
- 不显示图谱
- 不提取知识点
- 不做 BigBang 分析

**对外暴露的接口**：

```typescript
// API
POST   /api/v1/regions
GET    /api/v1/regions
DELETE /api/v1/regions/:id

GET    /api/v1/nodes/:node_id/messages    // 此时 node_id 只有 root
POST   /api/v1/nodes/:node_id/messages    // SSE 流式返回
```

**稳定的契约**：
- `Region` 必须有 `root_node_id`。
- `Message` 必须有 `node_id`。
- 对话上下文只包含当前节点消息（此时 ancestors 为空）。

---

### 模块 B：知识图谱与分支（Graph & Branching）

**产品价值**：用户可以从任意 assistant 回复创建子节点，图谱可视化展示知识结构。

**包含内容**：
- Node 的增删改查
- Edge 关系（parent → child）
- 从 assistant 消息创建子节点
- React Flow 图谱可视化
- 节点切换时加载对应对话
- 路径高亮
- dagre 自动布局

**与模块 A 的耦合点**：

| A 的契约 | B 的改动 |
|---------|---------|
| `Message.node_id` 原本固定为 root | B 让 `node_id` 动态化，每个节点有自己的消息 |
| `GET /nodes/:node_id/messages` | B 让不同 node_id 返回不同对话 |
| `POST /nodes/:node_id/messages` | B 让消息发送到指定节点 |
| 对话上下文只含当前节点 | B 需要新增「祖先摘要继承」 |

**新增接口**：

```typescript
POST   /api/v1/nodes                    // 创建子节点
PATCH  /api/v1/nodes/:id                // 更新节点标题、位置
DELETE /api/v1/nodes/:id                // 删除节点（级联删除消息）
GET    /api/v1/regions/:id/graph        // 获取图谱（nodes + edges）
```

**关键设计决策**：
- 创建子节点时，需要传入 `parent_id` 和 `parent_message_id`。
- 子节点初始化时，自动添加一条 system message 总结父节点内容。

---

### 模块 C：智能分析（Knowledge & Analysis）

**产品价值**：系统从对话中自动提取知识点，并提供 BigBang 全局分析和追问建议。

**包含内容**：
- 知识点提取（从单个节点对话）
- 知识点匹配（与当前问题相关）
- 知识点合并（去重）
- BigBang 图谱分析
- FollowUp 追问建议
- 知识点在图谱上的叠加显示

**与模块 A 的耦合**：

| A 的契约 | C 的依赖 |
|---------|---------|
| `Message` 模型 | C 需要读取消息内容进行提取 |
| `POST /nodes/:node_id/messages` | C 在发送消息前做知识点匹配，注入上下文 |

**与模块 B 的耦合**：

| B 的契约 | C 的依赖 |
|---------|---------|
| `Region` 与 `Node` 关系 | C 需要 Region 下所有节点做 BigBang 分析 |
| `Edge` 关系 | C 需要边信息分析知识结构 |
| `Graph` 数据 | C 需要在图谱上叠加知识点节点 |
| 子节点继承父节点摘要 | C 提取的知识点也需要被继承机制考虑 |

**新增接口**：

```typescript
POST   /api/v1/nodes/:node_id/knowledge/extract
POST   /api/v1/regions/:id/knowledge/match
POST   /api/v1/regions/:id/knowledge/merge
GET    /api/v1/regions/:id/knowledge

POST   /api/v1/regions/:id/analysis/bigbang   // SSE
POST   /api/v1/nodes/:node_id/follow-ups
```

---

## 3. 模块间耦合矩阵

```
        A     B     C
A       -     △     △
B       ○     -     △
C       ○     ○     -

○ = 被依赖（下层/基础模块）
△ = 依赖上层模块
- = 无直接关系
```

**解释**：
- B 依赖 A 的消息和节点模型。
- C 依赖 A 的消息模型和 B 的图谱结构。
- A 不依赖 B 和 C。
- B 不依赖 C。

这是理想的**单向依赖**结构。

---

## 4. 每个模块的完成标准

### 模块 A 完成标准

- [ ] 可以创建/删除 Region
- [ ] 每个 Region 自动有 root Node
- [ ] 可以在 root Node 下连续对话
- [ ] SSE 流式输出正常
- [ ] 刷新页面后对话不丢失
- [ ] 有基础测试覆盖
- [ ] 代码 <= 400 行/文件

### 模块 B 完成标准

- [ ] 可以从 assistant 消息创建子节点
- [ ] 切换节点时显示对应对话
- [ ] 图谱正确显示节点和边
- [ ] 子节点对话能继承父节点上下文
- [ ] 节点位置可保存、可自动布局
- [ ] 有基础测试覆盖

### 模块 C 完成标准

- [ ] 能自动/手动提取知识点
- [ ] 新消息能匹配相关知识点并注入上下文
- [ ] BigBang 能分析 Region 全图
- [ ] FollowUp 能基于当前节点给出追问建议
- [ ] 知识点可在图谱上显示
- [ ] 有基础测试覆盖

---

## 5. 新的开发路线图

### 阶段 0：骨架（1 周）

- [ ] 搭建 `deep_mind` 项目结构
- [ ] 配置 SQLite + SQLAlchemy
- [ ] 配置 FastAPI + CORS
- [ ] 配置 React + Vite + Tailwind + Zustand
- [ ] 定义基础类型（Region, Node, Message）

### 阶段 1：模块 A - 核心对话（3 周）

- [ ] Region CRUD API + UI
- [ ] root Node 自动创建
- [ ] 消息发送与 SSE 流式返回
- [ ] 消息持久化与列表展示
- [ ] 单元测试 + API 测试

**交付物**：一个可用的单区域对话工具。

### 阶段 2：模块 B - 图谱分支（4 周）

- [ ] Node/Edge 数据模型
- [ ] 创建子节点 API + UI
- [ ] React Flow 图谱渲染
- [ ] 节点切换与对话联动
- [ ] 祖先上下文继承
- [ ] 自动布局与手动拖拽
- [ ] 测试覆盖

**交付物**：带有知识图谱的分支对话工具。

### 阶段 3：模块 C - 智能分析（4 周）

- [ ] 知识点提取 prompt + API
- [ ] 知识点匹配与注入
- [ ] BigBang 分析 prompt + SSE
- [ ] FollowUp 建议
- [ ] 知识点图谱叠加
- [ ] 测试覆盖

**交付物**：完整的知识考古工具。

### 阶段 4：数据迁移与打磨（2 周）

- [ ] 旧版 SQLite 数据迁移脚本
- [ ] 性能优化（消息分页、图谱懒加载）
- [ ] 端到端测试
- [ ] 本地部署文档

**总工期预估：约 14 周（3.5 个月）**，比原方案更贴合实际开发节奏。

---

## 6. 关键原则

### 6.1 模块间只通过接口耦合

每个模块对外暴露最小接口，内部实现不泄露。

```python
# B 不直接访问 A 的数据库，只调用 A 的服务接口
class ConversationService:          # 属于 A
    async def get_messages(self, node_id): ...
    async def send_message(self, node_id, content): ...

class GraphService:                 # 属于 B
    def __init__(self, conversation_service: ConversationService):
        self.conversation = conversation_service
```

### 6.2 每完成一个模块就冻结其接口

模块 A 完成后，它的 API 和类型定义尽量不变。如果 B 发现 A 的接口不够用，优先在 A 上扩展而不是破坏。

### 6.3 延迟决策

- 不做分支前，不需要考虑图谱布局。
- 不做分析前，不需要考虑知识点模型。
- 每个阶段只解决当前阶段的问题。

### 6.4 可回滚

每个模块完成后都是一个可用版本，可以随时回退到上一个稳定模块。

---

## 7. 模块 A 详细开发计划

### 7.1 目标

完成一个**可用的单区域连续对话工具**。

用户能：
1. 创建一个 Region（知识区域）。
2. 进入 Region 后看到 root Node 下的对话界面。
3. 输入问题，AI 流式回复。
4. 刷新页面后对话保留。

### 7.2 范围

**包含**：
- Region CRUD
- root Node 自动创建
- Message 发送与流式接收
- 消息列表展示
- 简单的侧边栏切换 Region

**不包含**：
- 分支节点
- 图谱可视化
- 知识点提取
- BigBang 分析
- 主题切换（可用默认主题）
- 移动端适配（先桌面）

### 7.3 数据模型

```python
# domain/region.py
class Region:
    id: str
    name: str
    description: str | None
    root_node_id: str
    created_at: datetime

# domain/node.py
class Node:
    id: str
    region_id: str
    parent_id: str | None      # root 节点为 None
    title: str
    depth: int                 # root = 0
    created_at: datetime

# domain/message.py
class Message:
    id: str
    node_id: str
    role: Literal["user", "assistant", "system"]
    content: str
    created_at: datetime
```

### 7.4 数据库表

```sql
CREATE TABLE regions (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT,
    root_node_id TEXT NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE nodes (
    id TEXT PRIMARY KEY,
    region_id TEXT NOT NULL,
    parent_id TEXT,
    title TEXT NOT NULL,
    depth INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (region_id) REFERENCES regions(id)
);

CREATE TABLE messages (
    id TEXT PRIMARY KEY,
    node_id TEXT NOT NULL,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (node_id) REFERENCES nodes(id)
);
```

### 7.5 API 接口

```http
# Region
POST   /api/v1/regions
GET    /api/v1/regions
GET    /api/v1/regions/:id
DELETE /api/v1/regions/:id

# Node（模块 A 只读）
GET /api/v1/nodes/:id

# Message
GET  /api/v1/nodes/:node_id/messages
POST /api/v1/nodes/:node_id/messages    # SSE 流式返回
```

### 7.6 前端页面结构

```
App
├── Sidebar                # Region 列表 + 创建按钮
│   ├── RegionList
│   └── CreateRegionButton
└── MainPanel
    ├── RegionHeader       # Region 名称
    └── ConversationPanel
        ├── MessageList
        │   └── MessageItem
        └── MessageInput
```

### 7.7 前端状态设计

```typescript
interface Region {
  id: string;
  name: string;
  rootNodeId: string;
}

interface Message {
  id: string;
  nodeId: string;
  role: 'user' | 'assistant';
  content: string;
}

interface AppState {
  regions: Region[];
  activeRegionId: string | null;
  messages: Record<string, Message[]>;  // key: nodeId
  streamingMessageId: string | null;
  inputText: string;
}
```

### 7.8 开发任务清单

#### 后端

- [ ] 创建 `domain/region.py`、`domain/node.py`、`domain/message.py`
- [ ] 创建 `infra/db.py`，定义 SQLAlchemy 模型
- [ ] 创建 `infra/repositories.py`：RegionRepository、NodeRepository、MessageRepository
- [ ] 创建 `services/region_service.py`：Region CRUD，自动创建 root Node
- [ ] 创建 `services/conversation_service.py`：获取消息、发送消息、SSE 流式输出
- [ ] 创建 `web/routes.py`：Region 路由、Message 路由
- [ ] 配置 DI Container
- [ ] 写 Repository 单元测试
- [ ] 写 API 集成测试

#### 前端

- [ ] 创建 `shared/api.ts`：Region API、Message API、SSE 解析
- [ ] 创建 `shared/store.ts`：Zustand store
- [ ] 创建 `features/region/` 组件
- [ ] 创建 `features/conversation/` 组件
- [ ] 实现消息流式显示
- [ ] 写组件测试

#### 联调

- [ ] 创建 Region → 发送消息 → AI 回复 → 刷新保留
- [ ] 切换 Region → 显示对应对话
- [ ] 删除 Region → 级联清理

### 7.9 关键设计决策

1. **root Node 自动创建**：用户创建 Region 时，后端自动创建 `depth=0` 的 root Node。
2. **Message 必须有 node_id**：即使模块 A 只有 root Node，也要为模块 B 预留。
3. **SSE 流式返回**：`POST /nodes/:node_id/messages` 返回 `text/event-stream`。
4. **LLM 上下文只含当前节点消息**：模块 A 不实现祖先继承，但接口设计要允许后续扩展。

### 7.10 验收标准

- [ ] 可以创建 Region，自动进入对话页。
- [ ] 可以在输入框发送消息，AI 流式回复。
- [ ] 可以创建多个 Region，互相隔离。
- [ ] 可以删除 Region。
- [ ] 刷新页面后消息不丢失。
- [ ] 后端测试覆盖率 >= 70%。
- [ ] 前端核心组件有测试。
- [ ] 没有 >400 行的文件。

### 7.11 为模块 B 预留的接口

模块 A 完成后，以下契约应该已经稳定：

```python
# services/conversation_service.py
async def get_messages(self, node_id: str) -> list[Message]: ...
async def send_message(self, node_id: str, content: str) -> AsyncIterator[str]: ...

# web/routes.py
GET  /api/v1/nodes/:node_id/messages
POST /api/v1/nodes/:node_id/messages
```

模块 B 不需要改这些接口，只需要：
1. 让 `node_id` 可以不是 root。
2. 新增创建 Node 的接口。
3. 在对话上下文中加入祖先摘要（扩展 `send_message` 内部逻辑）。

---

## 8. 与 `REWRITE_PLAN.md` 的关系

- `REWRITE_PLAN.md` 描述**最终目标架构**（Clean Architecture、技术栈、数据模型）。
- `INCREMENTAL_DEVELOPMENT.md` 描述**怎么一步步走到目标架构**。

两个文档一起使用：
1. 先看 `REWRITE_PLAN.md` 知道最终长什么样。
2. 再看本文档知道先做什么、后做什么、每一步交付什么。

---

*本策略核心：少做提前设计，多做可独立运行的模块。*
