# DeepMind_Query v2

个人单机版知识蛛网 LLM 对话工具。

> 定位：只面向个人使用，零外部依赖（SQLite + 内存事件总线），不提前考虑分布式或多用户。

## 目录结构

```
deep_mind/
├── backend/                 # FastAPI 后端
│   ├── app/                 # 应用入口、配置、依赖注入
│   ├── domain/              # 领域模型（实体、值对象）
│   ├── services/            # 应用服务 / 用例
│   ├── infra/               # 数据库、LLM 客户端等基础设施
│   ├── web/                 # API 路由
│   └── tests/               # 测试
├── frontend/                # React + TypeScript 前端
│   └── src/
│       ├── features/        # 按业务功能拆分
│       │   ├── region/      # 知识区域
│       │   ├── graph/       # 知识图谱
│       │   ├── conversation/# 对话
│       │   └── analysis/    # BigBang 分析
│       └── shared/          # API 封装、状态管理、通用工具
├── data/                    # SQLite 数据库文件
└── scripts/                 # 工具脚本
```

## 快速开始

### 后端

```bash
cd backend
python -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
uvicorn app.main:app --reload --port 8000
```

### 前端

```bash
cd frontend
npm install
npm run dev
```

## 核心原则

1. 后端按 `domain → services → infra → web` 分层，依赖向内。
2. 前端按 `features` 拆分，每个功能有自己的组件、状态和 API。
3. 数据全部存在 `data/` 下的 SQLite 文件中，零配置。
4. 不引入 Redis / PostgreSQL / 消息队列等外部服务。
