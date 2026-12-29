# 在 Android 上使用 MindNova 1.23.3

Android 版把界面、数据引擎和图解播放器装在同一个应用里。先进入离线演示，就能建区域、写问题、分支和回看。需要新的模型回答、图解或练习时，到「区域 → 设置」接入支持的服务。测试连接和生成内容会使用选定的模型，远程调用可能收费。

## 在手机上操作

| 想做什么 | 操作与结果 |
| --- | --- |
| 提问 | 直接在起始页提问，或点「区域 → ＋ 新建」，填名称后点「创建区域」。主对话按回车换行，点「发送」才提交。单行的灵感胶囊有自己的发送键。 |
| 用选中的一段追问 | 在回答中长按并移动选区手柄，点输入区上方的「引用」或「就这句分支」。点击分支后仍可编辑，确认前不会发送。 |
| 阅读长内容 | 宽表、公式和代码可以各自左右滑动。用代码块上方的复制键取走正文。点顶部标题可以从完整路径回到某一层。 |
| 调整外观 | 从左上角打开区域栏，点「设置 → 外观与提示」。选择「跟随系统」可随手机切换深浅色。在「分区字号」中可分别调整区域栏、对话、图谱与记录、图解和题目。 |
| 看清一张大图 | 点右上方的图谱图标，首次打开时按可见空间排列节点。大图会优先显示当前路径和附近的节点。有多组方向时，点画布下方的组号直接切换，点「看全部」查看整体。收起再打开保留缩放，全屏与侧栏分别保留手调视野。 |
| 切换页面 | 返回键依次收起键盘、设置子页、当前浮层或侧栏。还在子节点时可继续返回上层。 |
| 操作交互网页 | 收到完整单文件网页后，在回答里直接操作。点「边看边聊」，窄屏会展开独立阅读区。全屏再返回、移回对话，同一张网页保留输入。 |
| 理解图解 | 在已完成的回答下点「图解」。生成时会同时准备案例讲解。点播放键旁的全屏图标放大。横放手机后，在左侧看图，右侧点「完整讲解」中的段落就能定位并暂停。转回竖屏仍保留该阶段。 |
| 练习与复习 | 点「生题」查看题干和选项。作答后核对带题号的解析。有足够横向空间时，上一题的解析和新题并排显示。若题目与图解匹配，点「看这题的图解」切换案例，点「回到原图」继续先前的进度。 |
| 带走资料 | 「区域」中可导出 Markdown。「导出交互图」保存单文件 HTML。用系统文件选择器确定位置。分享前检查文件里的文字和示例。 |

下列短片录自 Android 1.14.4 版的模拟器，1.23.3 的入口位置和图标已有调整。模型回复来自本机合成服务，演示界面、存储和交互使用真实应用代码。日常使用时，模型生成的内容和耗时会有差异。

- [在网页中计算三盒铅笔的总数](../android/inline.mp4)　填入 12，检查答案，全屏再移回对话。原来的输入仍可继续使用。
- [查看学习率如何改变位置](../android/scene.mp4)　初值为 4，每秒乘以 0.8。暂停并单步到第一秒，读数应为 3.2。放大后再复位。
- [用一道习题回到同一张图](../android/practice.mp4)　第二秒的读数为 2.56。查看判断依据，切到题目的演示，再回原图。

## 研究资料与备份

打开「区域 → 研究脉络 → 接入文件」。选择 UTF-8 的 MTL 0.1 JSON 文件，单次最多 512 KiB，也可以粘贴内容。预览会列出新增和跳过的条目。确认后可以通过「接入凭据」回看批次。追加时选中原脉络，再次提交相同批次不会增加同一条资料。文件格式可参阅[接入示例](research.md)。

Android 支持本机资料管理，不开放 Mac 上的外部工具配对和会话同步。普通区域导出不附带私有研究原文。主动放入普通消息的文字会随普通对话保存。网页预览与应用主页面隔离，不能直接使用应用的原生接口，依赖外网的内容可能无法运行。切换显示位置可以保留网页现场，关闭进程后网页中的临时输入可能消失。

**卸载或清空应用数据前，先备份。** 打开「区域 → 设置 → 数据 → 备份对话」，用系统文件选择器另存文件。整库备份含对话和研究资料，请私下保管。恢复会替换当前库，操作前建议单独留存现有数据。连接授权不会随备份迁移。

## 安装与更新

- 最低 Android 8.0，需支持 Web 消息通道的 Android System WebView。首次启动会准备本机引擎，慢设备可能需要多等几秒。如提示系统网页组件过旧，请更新 WebView 后再打开。
- 普通 64 位 ARM 手机选择 arm64 包。通用包还包含 x86_64。二者应用标识均为 `io.github.kieranfinn.deepmindquery`，只需安装一个。暂不提供 32 位包。
- 只有标识、签名证书与版本号满足 Android 更新条件时才能覆盖已有应用。同一版本自己构建的调试包和发行包通常签名不同。遇到签名冲突先保留旧应用和资料，核对原来的签名密钥。
- 仓库不含私钥、用户数据库或签名 APK。GitHub 上现有的自动发布流程只发布桌面包。

## 从源码打包

在 macOS 或 Linux 的项目根目录运行。需要 Node.js 24、JDK 17、Gradle 8.14.3、Python 3.14、Rust 稳定工具链、curl 和 Android SDK。此版本使用 SDK Platform 36、Build Tools 35.0.0 和 36.0.0、NDK 28.2.13676358。设置 `ANDROID_HOME`、`ANDROID_NDK_HOME` 和 `JAVA_HOME`，使 `python3.14`、`python3`、`rustup`、`cargo`、`gradle` 能在终端运行。

```bash
rustup target add aarch64-linux-android x86_64-linux-android
bash android/wheels.sh
(cd frontend && npm ci && npm run build -- --mode android)
python3.14 scripts/package_common.py build/android --android
(cd android && gradle --no-daemon assembleDebug assembleRelease lintDebug lintRelease)
```

首次构建会下载依赖，在临时环境里为两种 ABI 编译 Python 原生扩展。可复用 `build/android/wheels`。重打包时，先将上次生成的 `build/android/assets`、`backend` 和 `requirements.txt` 移到临时目录，避免新旧文件混合。只需手机安装包时在 Gradle 命令加 `-Parm64Only=true`。

调试包在 `android/app/build/outputs/apk/debug/app-debug.apk`。发行包默认未签名。可使用 Android Studio 的签名功能，或用自己的密钥按下列步骤签名。密钥长期保存在仓库外，口令在命令提示时输入。

```bash
tools="$ANDROID_HOME/build-tools/36.0.0"
release=android/app/build/outputs/apk/release/app-release-unsigned.apk
"$tools/zipalign" -P 16 -c 4 "$release"
"$tools/apksigner" sign --ks "$MY_ANDROID_KEYSTORE" --out MindNova.apk "$release"
"$tools/apksigner" verify --verbose --print-certs MindNova.apk
```

## 在空白模拟器里核对

只使用没有 MindNova 安装记录的临时模拟器。填写当前模拟器的真实序列号，以下用 `emulator-5554` 示范。检查脚本只操作指定模拟器，拒绝真机和已有应用。结束时会卸载这次测试包。截图保存到指定目录。

```bash
node --test frontend/apps/android-check.test.mjs
ANDROID_SERIAL=emulator-5554 node frontend/apps/check.mjs android \
  android/app/build/outputs/apk/debug/app-debug.apk build/android-shots
```

此流程使用 ADB 和调试版 WebView，合成服务只在回环地址监听。它验证问答流、分支、返回、转屏、本机模型连接、Big Bang、隔离网页、三维案例、练习联动、主题和数据库恢复。签名发行包装机核验需单独进行，发行包关闭了调试通道。
