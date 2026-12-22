# DeepMind Query

和 AI 对话的学习工具。对话可以从任意一句回答分叉，走过的路会画成图；走得够远之后，还能回头分析自己是怎么一步步想明白的。

![对话、分支和图谱](docs/screenshot.png)

有 Mac、Windows 和安卓三个版本，对话只存在你自己的设备上。为什么这样设计、改代码要守什么规矩，都在 [DESIGN.md](DESIGN.md)。

## 安装

**Windows 10 / 11**：到[下载页](https://github.com/KieranFinn/DeepMind_Query/releases/latest)下载 `DeepMind-Query-Windows.exe`，双击安装，桌面会出现图标。安装包没有买签名证书，如果弹出“Windows 已保护你的电脑”，点“更多信息”→“仍要运行”。

**安卓 8.0 以上**：到[下载页](https://github.com/KieranFinn/DeepMind_Query/releases/latest)下载 `DeepMind-Query-Android.apk`，在手机上点开安装。系统会问要不要允许安装这个来源的应用，允许就行。

**Mac**：要自己从源码做出来，只支持苹果芯片（macOS 15 以上）。需要先有：

- 苹果的命令行工具：`xcode-select --install`
- 用 [Homebrew](https://brew.sh) 装的 Python 3.14 和 Node.js：`brew install python@3.14 node`

下载这个仓库，在它的文件夹里依次运行：

```bash
python3.14 -m venv backend/.venv && backend/.venv/bin/pip install -r backend/requirements-lock.txt
```

```bash
(cd frontend && npm ci)
```

```bash
bash desktop/build.sh
```

它会装进「应用程序」，并在桌面放一个图标。

## 打开

打开 **DeepMind Query** 图标。Mac 和 Windows 的在桌面上，手机的在应用列表里。

关掉窗口就是退出，对话都已经存好。

## 第一次用

1. 点左上角“新建”，给要学的主题起个名字，然后提一个问题。
2. 在回答里选中一句想深究的话，点“就这句分支”，接着问。
3. 点图谱里的节点，回到前面，再从另一句回答分出一条路。两条路互不干扰。
4. 聊满 3 轮之后，点“生成 BigBang 区域报告”，看看自己是怎么走过来的。

刚打开时是**离线演示**，回答是固定的占位内容，不联网、不收费，适合先熟悉操作。

## 接入真正的模型

打开左下角的“设置”→“接入真正的模型”，选一家服务商，填上它给你的密钥，点“测试连接”，再保存。

- 密钥存在你的用户目录 `~/.deepmind-query/`，不会再显示出来。
- 费用由那家服务商收取。提问、追问建议、知识卡、报告、测试连接都会调用模型；内容太长时，还会多调用一次来写摘要。
- 如果在终端里设过 `DEEPSEEK_API_KEY`，选 DeepSeek 时密钥可以留空。

## 数据和备份

对话存在 `~/.deepmind-query/deep_mind.db`，和应用分开。换新版、删掉应用或这个项目文件夹，都不会丢对话。安卓例外：对话存在应用里，更新不会丢，但卸载会一起删掉，所以卸载前先备份。

备份和恢复，Mac 在菜单「文件」里，Windows 和安卓在设置里。恢复之前，会先把现在的对话另存一份。

每台设备各存各的，互相不同步。要把对话搬到另一台设备，就在这边备份，把文件传过去，再在那边恢复。

## 遇到问题

| 现象 | 怎么办 |
|---|---|
| 提示密钥无效、余额不足、找不到模型 | 到设置里检查，点“测试连接”会说明原因 |
| 回答下面写着“未完成” | 中途断开了，点“重新生成”，不会重复提问 |
| 提示程序内部没有响应 | Mac 按 ⌘R 重新载入；还不行就退出再打开 |
| 想知道哪里出错了 | Mac 在菜单「帮助」→「查看运行日志」；Windows 在 `%LOCALAPPDATA%\DeepMind Query\engine.log` |

## 给改代码的人

先按上面“安装”那一节装好依赖（跑测试要 Node.js 22.18 以上），再装测试用的浏览器：

```bash
cd frontend && npx playwright install chromium
```

改界面时想边改边看，就开两个终端，然后用浏览器打开 http://127.0.0.1:5173 ：

```bash
cd backend && .venv/bin/python -m uvicorn app.main:app --reload --port 8000
```

```bash
cd frontend && npm run dev
```

改完跑一遍全部检查，大约半分钟。不联网，不碰真实对话，也不会用到真实密钥：

```bash
bash scripts/verify.sh
```

再做成应用，换掉旧版（先退出正开着的应用）：

```bash
bash desktop/build.sh
```

| 位置 | 内容 |
|---|---|
| `desktop/` | Mac 版的窗口、菜单、图标和打包 |
| `windows/`、`android/` | Windows 版和安卓版的外壳和打包，在 GitHub 上自动做出来并测试 |
| `frontend/` | 界面 |
| `backend/` | 引擎：`domain` 概念和规则，`services` 业务步骤，`infra` 数据库和模型，`web` 接口 |
| `scripts/verify.sh` | 一次跑完全部检查 |
| `scripts/verify_clean.sh` | 复制一份干净的源码，从零安装再检查，需要联网 |
| `docs/API.md` | 接口说明，以及 V1 数据怎么对应过来 |
| `docs/archive/` | 三代项目的旧文档 |

从 V1 导入旧对话（只读旧库，重复执行不会重复导入，导入前先退出应用）：

```bash
cd backend && .venv/bin/python -m infra.migration --source V1的数据库 --target ~/.deepmind-query/deep_mind.db
```
