# 自动化测试怎么用

> 默认离线：不联网，不花钱，不碰 `~/.deepmind-query/` 里的真实对话。代码都在 `testing/`，不会打包进应用。

```bash
python3 scripts/test_system.py plan --suite full-offline    # 只看要跑什么、跑不了什么
python3 scripts/test_system.py run --suite smoke            # 改完代码先跑，几秒
python3 scripts/test_system.py run --suite regression       # 全部固定案例，约半分钟
python3 scripts/test_system.py run --suite full-offline     # 再加上项目里所有现成的检查和 Mac 应用自测
python3 scripts/test_system.py run --case CORE-JOURNEY-001 --platform browser --times 2
python3 scripts/test_system.py reproduce --run 运行编号 --failure 1
python3 scripts/test_system.py report --run 新的 --compare 旧的
```

跑完给出一份 `report.html`，断网也能打开。退出码：0 全部通过，1 有失败，2 没测全，3 测试程序自己出错，4 中途停了。没测到的平台会写明，不算通过。

## 它和原来的测试有什么不同

原来的测试看的是应用自己说的结果。这一套另外记了一本小账（`testing/oracles/world.py`），照设计文档的规则自己算，不引用应用的任何代码。每做一个动作，就从里到外对一遍：

1. **原始的演化记录**，在读时间轴之前看。读时间轴会顺手补上漏记的步骤，先读就看不出漏了。
2. **数据库**的每一行：节点、线、消息、小票、知识卡、报告、位置，还有没有悬空的引用。
3. **真正发给模型的内容**，逐句和这条路上该看到的对照。
4. **调用次数**：该花钱的地方一次，不该花的地方零次；一步也连不到外面。
5. **界面**停下来的样子：路径树、图谱、标题、消息，和页面有没有报错。
6. **回放**的每一帧，用应用真正的构帧函数算出来，和小账当时的样子一样。

## 一个案例长什么样

`testing/cases/` 里一个案例一个 JSON，格式在 `testing/schemas/case.schema.json`。动作只能用登记过的（`testing/runner/actions*.py`）。编号用 `{"$ref": "node.b"}` 指，每次跑的真实编号都不同。同一个案例走接口和走浏览器共用一份预期。

加一个新功能时：登记动作，写清做完之后小账怎么变、该调几次模型；在案例里走一遍；在 `testing/coverage/obligations.json` 写上七个方面各由什么来证明。写测试先证明它会失败：`testing/tests/sabotage.py` 里有几种故意弄坏应用的办法，查不出来就说明核对没有用。

## 隔离

每次尝试一个新目录，自己的数据库、设置、主目录、端口和进程。启动后先对编号和进程号，确认连着的就是它。环境变量里的密钥和代理一概不带进去。引擎和浏览器都只许连本机，想连外面会被拦下并记下来。测试目录放到正式数据旁边、用符号链接绕出去，都会直接拒绝。

故障开关只在测试引擎里有，要带这次启动时才有的口令；正式的应用没有这个入口。
