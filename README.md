<h1 align="center"><img src="docs/images/banner.png" width="100%" alt="MindNova：一个问题，两条独立路径。标志是一个朝右上开口的圆，一颗星从里面飞出去"></h1>

<p align="center">
  <a href="https://github.com/KieranFinn/MindNova/releases/latest/download/MindNova-Windows.exe"><img src="docs/images/button-windows.png" height="40" alt="下载 Windows 版"></a>&nbsp;
  <a href="#安装"><img src="docs/images/button-mac.png" height="40" alt="Mac 版安装方法"></a>&nbsp;
  <a href="docs/demo.mp4"><img src="docs/images/button-video.png" height="40" alt="看完整演示"></a>
</p>

和 AI 对话的学习工具。对话可以从任意一句回答分叉，走过的路会画成图；走得够远之后，还能回头分析自己是怎么一步步想明白的。

<p align="center">
  <a href="docs/demo.mp4"><img src="docs/images/demo.webp" width="100%" alt="演示：提问，选中一句话分叉，从图谱回到起点再走一条路，生成报告"></a>
  <br><sub>画面是真实界面，其中的回答是为演示写好的内容。点画面看高清版。</sub>
</p>

<table>
  <tr>
    <td width="33%"><img src="docs/images/branch.png" alt="选中回答里的一句话，点“就这句分支”"></td>
    <td width="33%"><img src="docs/images/graph.png" alt="七个节点的分支图谱，粗线是走到当前节点的路"></td>
    <td width="33%"><img src="docs/images/report.png" alt="报告里的盲点和下一步可以问的问题"></td>
  </tr>
  <tr>
    <td valign="top"><b>从一句话分叉</b><br>选中想深究的一句，接着问。新分支记得来时的路，不和别的分支互相干扰。</td>
    <td valign="top"><b>走过的路画成图</b><br>点任何一个节点就能回去，再换个方向走。</td>
    <td valign="top"><b>回头看自己怎么想的</b><br>报告讲你的思路和盲点，结论能点回原话。</td>
  </tr>
</table>

有 Mac、Windows 和安卓三个版本，对话只存在你自己的设备上。为什么这样设计、改代码要守什么规矩，都在 [DESIGN.md](DESIGN.md)。

## 安装

**Windows 10 / 11**：到[下载页](https://github.com/KieranFinn/MindNova/releases/latest)下载 `MindNova-Windows.exe`，双击安装，桌面会出现图标。安装包没有买签名证书，如果弹出“Windows 已保护你的电脑”，点“更多信息”→“仍要运行”。

**安卓 8.0 以上**：改名后的安装包还没有发布，暂时要自己从源码做，步骤见 `.github/workflows/regression.yml` 里的 `android`。

**Mac**（苹果芯片，macOS 15 以上）：打开「终端」，粘贴这一行，按回车：

```bash
curl -fsSL https://raw.githubusercontent.com/KieranFinn/MindNova/main/desktop/install.sh | bash
```

它会下载最新版，放进「应用程序」并打开。应用没有苹果的付费签名，用浏览器下载会被系统拦住，所以第一次要这样装。

### 更新

Mac 和 Windows 版打开时会看看有没有新版，有的话左下角会提醒，点“更新并重新打开”就行，对话不受影响。不想让它自动看，可以在设置里关掉。1.0（那时叫 DeepMind Query）没有这个功能，要照上面的办法再装一次。Windows 会直接换掉旧版；Mac 上旧的应用会留着，确认新版没问题后，自己把它拖进废纸篓。安卓版暂时不能自动更新。

### 自己从源码做 Mac 版

需要先有：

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

打开 **MindNova** 图标。Mac 和 Windows 的在桌面上，手机的在应用列表里。

关掉窗口就是退出，对话都已经存好。

## 第一次用

1. 点左上角“新建”，给要学的主题起个名字，然后提一个问题。
2. 在回答里选中一句想深究的话，点“就这句分支”，接着问。
3. 点图谱里的节点，回到前面，再从另一句回答分出一条路。两条路互不干扰。
4. 聊满 3 轮之后，点“生成 BigBang 区域报告”，看看自己是怎么走过来的。

刚打开时是**离线演示**，回答是固定的占位内容，提问不会发出去，也不收费，适合先熟悉操作。

## 从几个起点找共同主题

在“探索路径”或“分支图谱”里，点“＋ 同级”添加并列起点。点“↑ 抽象”可以预览所有起点之间的联系。找到合适的父主题后，点“采用抽象”，原有起点就会一起移到它下面。你也可以取消，图谱不会改变。

可以用“梯度下降”试一试。只有这一个起点时，离线演示会给出父主题“优化方法”，再用虚线画出“牛顿法”和“坐标下降法”。点开虚线节点，按 Tab、Enter 或点“补全”填入预设问题，改写后再发送。收到完整回答，觉得它确实和父主题有关，就点“确认关联”。这时连线会变实，节点可以继续分支，也会计入区域报告。

## 灵感胶囊

左边“研究区域”下面有一栏“灵感胶囊”。冒出个念头，直接打进去按回车，马上就能聊，不用先想它属于哪个区域。

想清楚了，就把它拖出来：

- 拖到某个研究区域的名字上，它就进那个区域。
- 拖进打开的图谱里，松手的地方就是它的位置。

它会变成一个独立的节点，对话一起带过去，之后可以分支、提取知识、参与抽象。放错地方会自己飞回来，按 Esc 也能放弃。手机上按住再拖。

胶囊最多留 20 条。再记一条，最久没聊的那条就自动消失，对话也一起删掉，找不回来，所以想留的早点拖进区域。

## 回放一个区域是怎么长成的

每个区域从建立起，就自动记下每一步：提问、分支、同级、抽象、改名、删除、拖动……不用按“开始录制”。

点图谱上的“回放”，会像录像一样从第一步放起。底下的时间轴可以拖，左右键一步一步走，左边列着全部步骤，点哪步看哪步。图谱显示的是当时的样子，删掉的分支也会再长出来。点图上的节点，能看它当时聊到哪里。

以前建的区域也能回放。那时没有记录，步骤是按现有内容推算的，标着“推算”；当时改过名、删过什么，就看不到了。

## 找出两段对话之间的联系

在图谱里选中一个聊过的节点，点上面的“寻找联系”。下面会滑出一张清单，列出这个区域里和它说到同样东西的节点，两边的原话并排放着，相同的说法标了出来。点哪句，中间就跳到哪句。关掉清单，就回到你出发的地方。

它只在本机比对原话，不调用模型，不花钱，也不会改动图谱。所以它只认得出相同的说法：一边说“步长”、另一边说“学习率”，它看不出是一回事。找到的只是“可能有关”，要不要当真由你判断。本来就在一条路上的上下级不会再列。

## 接入真正的模型

打开左下角的“设置”→“接入真正的模型”，选一家服务商，填上它给你的密钥，点“测试连接”，再保存。

- 密钥存在你的用户目录 `~/.deepmind-query/`，不会再显示出来。
- 费用由那家服务商收取。提问、抽象预览、追问建议、知识卡、报告和测试连接都会调用模型。内容太长时，还会多调用一次来写摘要。抽象预览会发送当前区域全部起点的标题和首尾完整问答摘录，采用预览和确认关联都不会再次调用模型。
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

改东西时不用重新做应用，在浏览器里看就行。一条命令，会自己打开网页，改了代码马上就变：

```bash
python3 scripts/dev.py
```

它用一份练手的数据，和真正的对话分开，也不花钱。想拿自己的对话看效果，加上 `--mine`，会复制一份来看，原来的不会动。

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
