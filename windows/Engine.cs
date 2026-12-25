using System;
using System.Diagnostics;
using System.IO;
using System.Text;

namespace DeepMindQuery
{
    /// <summary>
    /// 引擎：负责对话、存储和调用模型。和它一行一条 JSON 地说话，走标准输入输出，没有端口。
    /// 窗口一关，它的标准输入就断开，跟着退出，所以崩溃时也不会留下后台程序。
    /// </summary>
    internal sealed class Engine : IDisposable
    {
        private static readonly UTF8Encoding Utf8 = new UTF8Encoding(false);
        private readonly string root;
        private Process? process;
        private StreamWriter? input;
        private StreamWriter? log;
        private DateTime readyAt = DateTime.MaxValue;
        private bool closing;

        /// <summary>引擎说的每一行，在后台线程上触发。</summary>
        public event Action<string>? Line;
        /// <summary>意外停掉了。参数表示有没有重新启动。</summary>
        public event Action<bool>? Stopped;

        public Engine(string root) { this.root = root; }

        /// <summary>改名前就用的文件夹，里面有草稿和主题，跟着改名就会丢。</summary>
        public const string DataFolder = "DeepMind Query";

        public static string LogPath => Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), DataFolder, "engine.log");

        public void Start()
        {
            Directory.CreateDirectory(Path.GetDirectoryName(LogPath)!);
            log = new StreamWriter(LogPath, false, Utf8) { AutoFlush = true };
            var info = new ProcessStartInfo(Path.Combine(root, "python", "python.exe"), "-m app.bridge")
            {
                WorkingDirectory = root, UseShellExecute = false, CreateNoWindow = true,
                RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true,
                StandardOutputEncoding = Utf8, StandardErrorEncoding = Utf8,
            };
            info.EnvironmentVariables["PYTHONUTF8"] = "1";
            info.EnvironmentVariables["UPDATE_PLATFORM"] = "windows"; // 说明自己是谁，引擎才会检查更新
            info.EnvironmentVariables["PYTHONDONTWRITEBYTECODE"] = "1";
            var started = new Process { StartInfo = info, EnableRaisingEvents = true };
            started.OutputDataReceived += (_, e) => { if (e.Data != null) Received(e.Data); };
            started.ErrorDataReceived += (_, e) => { if (e.Data != null) log?.WriteLine(e.Data); };
            started.Exited += (_, __) => Exited(started);
            started.Start();
            started.BeginOutputReadLine();
            started.BeginErrorReadLine();
            process = started;
            input = new StreamWriter(started.StandardInput.BaseStream, Utf8) { AutoFlush = true, NewLine = "\n" };
        }

        public void Send(string line)
        {
            try { lock (this) input?.WriteLine(line); }
            catch (IOException) { /* 刚好停掉了，Exited 会处理 */ }
        }

        private void Received(string line)
        {
            if (line.StartsWith("{\"ready\"", StringComparison.Ordinal)) readyAt = DateTime.UtcNow;
            Line?.Invoke(line);
        }

        private void Exited(Process old)
        {
            if (closing || old != process) return;
            // 用了一阵才停的，重新启动就好；刚启动就停说明哪里坏了，反复重启没有用
            var again = readyAt != DateTime.MaxValue && (DateTime.UtcNow - readyAt).TotalSeconds > 5;
            readyAt = DateTime.MaxValue;
            log?.Dispose();
            if (again) Start();
            Stopped?.Invoke(again);
        }

        public void Dispose()
        {
            closing = true;
            try { input?.Dispose(); } catch (IOException) { }
            if (process != null && !process.WaitForExit(5000)) process.Kill();
            log?.Dispose();
        }
    }
}
