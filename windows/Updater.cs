using System;
using System.Diagnostics;
using System.IO;

namespace DeepMindQuery
{
    /// <summary>运行下载好的安装包来换上新版。下载和核对由引擎做，安装包自己会等应用退出、装完再打开。</summary>
    internal static class Updater
    {
        /// <summary>和引擎设置里的 update_dir 一致，测试时用环境变量指到别处。</summary>
        public static string Package => Path.Combine(
            Environment.GetEnvironmentVariable("UPDATE_DIR")
                ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".deepmind-query", "updates"),
            "update.exe");

        /// <summary>在引擎停掉之后调用。UPDATE=1 让 installer.iss 装完后重新打开应用。</summary>
        public static void Run() =>
            Process.Start(new ProcessStartInfo(Package, "/SILENT /SUPPRESSMSGBOXES /NORESTART /UPDATE=1") { UseShellExecute = false });
    }
}
