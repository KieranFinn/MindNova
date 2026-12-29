# 在 Windows 上使用 MindNova 1.23.3

适用于 Windows 10 或 11 x64。界面由 Edge WebView2 显示，运行需要 .NET Framework 4.8。安装包内含数据引擎和 Python，日常使用无需启动单独的服务。

## 安装与更新

从[构建记录](https://github.com/KieranFinn/MindNova/actions/workflows/regression.yml)选择与目标提交一致的成功 Windows 任务，登录后下载 `windows` 构建产物。解压后运行 `build/MindNova-Windows.exe`。当前用户的安装目录是 `%LOCALAPPDATA%\Programs\MindNova`。先退出旧版再升级。未签名程序请先核对来源、文件完整性和版本。

如果拿到的是便携压缩包，将整个目录解压到一个新文件夹，再打开 `MindNova.exe`。请保留同目录的 `frontend`、`backend`、`python`、`packages` 和 `runtimes`。便携版同样使用当前用户的数据目录。

1. 第一次启动可以用离线演示。点「＋ 新建」，填入区域名，点「创建区域」。发送一段含代码、公式的问题，回答继续写时可以横向滚动代码。
2. 在已完成的回答里划词，点「从这里分支」。核对来源和输入内容后创建分支，从图谱回到原节点。使用 [模型管理与任务分配](models.md) 接入自己的服务，远程推理可能收费。
3. 在回答内操作[交互网页和图解](figures.md)。网页移到右侧、全屏再移回时保留输入。Windows 没有随包提供 Mac 的 Metal 推理引擎。需要推理时使用已配置的兼容服务。
4. 「设置 → 数据与版本」可以备份和恢复。对话库在 `%USERPROFILE%\.deepmind-query\deep_mind.db`。卸载前请备份，恢复会替换当前库。日志在 `%LOCALAPPDATA%\DeepMind Query\engine.log`。

## 在 Windows 上构建

需要 Python 3.14 x64、Node.js 24、.NET SDK、.NET Framework 4.8 引用程序集、PowerShell 7 和 Inno Setup 6。在项目根目录运行以下命令。

```powershell
npm ci --prefix frontend
pwsh -File windows/build.ps1
```

安装包写入 `build\MindNova-Windows.exe`。使用新的 Windows 测试账户安装后，按[测试说明](../testing.md)核对应用与更新。测试会拒绝带有现有 MindNova 数据的账户。
