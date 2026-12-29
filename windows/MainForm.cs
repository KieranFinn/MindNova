using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace DeepMindQuery
{
    /// <summary>唯一的窗口。界面从应用文件夹里读，请求转给引擎；存文件这类要系统帮忙的事在这里做。</summary>
    internal sealed class MainForm : Form
    {
        private const string Title = "MindNova";
        private const string Host = "app.deepmind-query.example"; // 不存在的网址，只指向应用自己的界面文件夹
        private const string Home = "https://" + Host + "/index.html";

        private readonly string root = AppDomain.CurrentDomain.BaseDirectory;
        private readonly WebView2 web = new WebView2 { Dock = DockStyle.Fill };
        private readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
        private readonly Engine engine;
        private readonly PreviewPages previews = new PreviewPages();
        private readonly Queue<string> early = new Queue<string>();
        private readonly Dictionary<int, Action<string?>> tasks = new Dictionary<int, Action<string?>>();
        private readonly HashSet<string> generating = new HashSet<string>();
        private int nextTask;
        private bool ready;
        private bool updating;

        public MainForm()
        {
            Text = Title;
            Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            MinimumSize = new Size(480, 480);
            StartPosition = FormStartPosition.CenterScreen;
            ClientSize = new Size(1280, 800);
            BackColor = Color.FromArgb(0xf7, 0xfa, 0xf8);
            Controls.Add(web);
            engine = new Engine(root);
            engine.Line += line => Later(() => FromEngine(line));
            engine.Stopped += again => Later(() => EngineStopped(again));
        }

        protected override async void OnLoad(EventArgs e)
        {
            base.OnLoad(e);
            try
            {
                engine.Start();
                var data = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), Engine.DataFolder, "WebView");
                // 自动测试靠它连上窗口；系统自带的同名开关在管理员身份下不起作用
                var options = new CoreWebView2EnvironmentOptions(Environment.GetEnvironmentVariable("DMQ_BROWSER_ARGUMENTS"));
                await web.EnsureCoreWebView2Async(await CoreWebView2Environment.CreateAsync(null, data, options));
            }
            catch (WebView2RuntimeNotFoundException)
            {
                Tell("这台电脑缺少微软的 WebView2 组件。装好之后再打开就行，点确定会打开下载页面。");
                Process.Start("https://developer.microsoft.com/microsoft-edge/webview2/");
                Close();
                return;
            }
            catch (Exception error)
            {
                Tell("没能启动：" + error.Message);
                Close();
                return;
            }
            var core = web.CoreWebView2;
            core.Settings.AreDevToolsEnabled = false;
            core.Settings.AreBrowserAcceleratorKeysEnabled = false; // F5、Ctrl+P 这些是浏览器的，不是我们的
            core.Settings.IsStatusBarEnabled = false;
            core.SetVirtualHostNameToFolderMapping(
                Host, Path.Combine(root, "frontend"), CoreWebView2HostResourceAccessKind.DenyCors);
            previews.Attach(core);
            FormClosed += (_, __) => previews.Dispose();
            core.WebMessageReceived += (_, m) =>
            {
                if (m.Source == Home && core.Source == Home) FromPage(m.TryGetWebMessageAsString());
            };
            core.NavigationStarting += (_, n) =>
            {
                if (n.Uri == Home) return;
                n.Cancel = true;
                if (n.IsUserInitiated) OpenLink(n.Uri);
            };
            core.NewWindowRequested += (_, n) => { n.Handled = true; if (n.IsUserInitiated) OpenLink(n.Uri); };
            core.Navigate(Home);
        }

        // ── 界面 ↔ 引擎 ──

        private void FromPage(string text)
        {
            var message = json.Deserialize<Dictionary<string, object>>(text);
            if (message.TryGetValue("shell", out var shell))
            {
                FromShell((Dictionary<string, object>)shell);
                return;
            }
            if (message.TryGetValue("path", out var route) && route is string path && path.StartsWith("/_inline/", StringComparison.Ordinal))
            {
                var url = path == "/_inline/page" && message.TryGetValue("method", out var method) && method as string == "POST"
                    && message.TryGetValue("body", out var body) && body is string payload ? previews.Register(payload) : null;
                web.CoreWebView2.PostWebMessageAsString(json.Serialize(new
                {
                    id = message["id"], status = url == null ? 422 : 200, text = url ?? "", end = true,
                }));
                return;
            }
            if (text.Contains("text/event-stream")) generating.Add(message["id"].ToString());
            if (ready) engine.Send(text); else early.Enqueue(text); // 引擎还在启动，先排着
        }

        private void FromEngine(string line)
        {
            if (line.StartsWith("{\"ready\"", StringComparison.Ordinal))
            {
                ready = true;
                while (early.Count > 0) engine.Send(early.Dequeue());
                return;
            }
            var message = json.Deserialize<Dictionary<string, object>>(line);
            var key = Convert.ToInt32(message["id"]);
            var over = message.ContainsKey("end") || message.ContainsKey("error");
            if (key < 0)
            {
                if (!over || !tasks.TryGetValue(key, out var done)) return;
                tasks.Remove(key);
                done(message.TryGetValue("error", out var error) ? (string)error : null);
                return;
            }
            if (over) generating.Remove(key.ToString());
            web.CoreWebView2?.PostWebMessageAsString(line);
        }

        private void EngineStopped(bool again)
        {
            ready = false;
            generating.Clear();
            if (again) web.CoreWebView2?.Reload();
            else Tell("程序的核心部分停了。请重新打开应用；还不行，把这份日志发给开发者：\n" + Engine.LogPath);
        }

        /// <summary>让引擎做备份或恢复。编号用负数，和界面的请求分开。</summary>
        private void Run(string task, string path, Action<string?> done)
        {
            tasks[--nextTask] = done;
            engine.Send(json.Serialize(new { id = nextTask, task, path }));
        }

        // ── 界面请外壳做的事 ──

        private void FromShell(Dictionary<string, object> message)
        {
            string Get(string name) => message.TryGetValue(name, out var value) ? value as string ?? "" : "";
            switch (Get("kind"))
            {
                case "title":
                    Text = Get("text") == "" ? Title : Get("text") + " - " + Title;
                    break;
                case "theme":
                    Recolor(Get("background"), message.TryGetValue("dark", out var dark) && dark is true);
                    break;
                case "save":
                    Save(Get("name"), Get("format") == "html" ? "HTML|*.html" : "Markdown|*.md",
                        path => File.WriteAllText(path, Get("text"), new UTF8Encoding(false)));
                    break;
                case "update":
                    updating = true;
                    Later(Close); // 等这条消息处理完再关，它就是窗口里的网页发来的
                    break;
                case "backup":
                    Backup();
                    break;
                case "restore":
                    Restore();
                    break;
            }
        }

        private void Backup() =>
            Save("MindNova 备份 " + DateTime.Now.ToString("yyyy-MM-dd") + ".db", "备份|*.db", path =>
            {
                File.Delete(path); // 对话框里已经问过要不要替换
                Run("backup", path, error => Tell(error ?? "已备份到：\n" + path));
            });

        private void Restore()
        {
            using (var dialog = new OpenFileDialog { Filter = "备份|*.db", Title = "选一个以前的备份" })
            {
                if (dialog.ShowDialog(this) != DialogResult.OK) return;
                Run("restore", dialog.FileName, error =>
                {
                    if (error == null) web.CoreWebView2.Reload();
                    Tell(error == null ? "已恢复。原来的对话另存了一份，在数据文件夹的 backups 里。" : "没有成功，现在的对话没有变。\n" + error);
                });
            }
        }

        private void Save(string name, string filter, Action<string> write)
        {
            foreach (var bad in Path.GetInvalidFileNameChars()) name = name.Replace(bad, '-');
            using (var dialog = new SaveFileDialog {
                FileName = name, Filter = filter, AddExtension = true, DefaultExt = Path.GetExtension(name).TrimStart('.')
            })
            {
                if (dialog.ShowDialog(this) != DialogResult.OK) return;
                try { write(dialog.FileName); }
                catch (Exception error) when (error is IOException || error is UnauthorizedAccessException) { Tell("没能保存：" + error.Message); }
            }
        }

        private static void OpenLink(string address)
        {
            if (Uri.TryCreate(address, UriKind.Absolute, out var uri)
                && (uri.Scheme == "http" || uri.Scheme == "https" || uri.Scheme == "mailto") && uri.Host != Host)
                Process.Start(uri.AbsoluteUri);
        }

        private void Recolor(string background, bool dark)
        {
            try { BackColor = ColorTranslator.FromHtml(background); } catch (Exception) { return; }
            var on = dark ? 1 : 0;
            DwmSetWindowAttribute(Handle, 20, ref on, sizeof(int)); // 标题栏跟着变深色
        }

        // ── 窗口 ──

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            if (generating.Count > 0 && e.CloseReason == CloseReason.UserClosing)
                e.Cancel = MessageBox.Show(
                    this, "还在生成，现在退出吗？\n已经写出来的回答会保存。正在做的报告不会保存。", Title,
                    MessageBoxButtons.YesNo, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2) != DialogResult.Yes;
            if (e.Cancel) updating = false; // 选了继续等，下次关窗口就只是关窗口
            else
            {
                Hide();
                engine.Dispose();
                if (updating) InstallUpdate();
            }
            base.OnFormClosing(e);
        }

        private static void InstallUpdate()
        {
            try { Updater.Run(); }
            catch (Exception error) when (error is IOException || error is System.ComponentModel.Win32Exception)
            {
                MessageBox.Show("没能更新，还是原来的版本。\n" + error.Message, Title);
            }
        }

        private void Tell(string text) => MessageBox.Show(this, text, Title);

        private void Later(Action work)
        {
            if (IsHandleCreated && !IsDisposed) BeginInvoke(work);
        }

        public static void ShowExisting()
        {
            foreach (var other in Process.GetProcessesByName(Process.GetCurrentProcess().ProcessName))
            {
                if (other.MainWindowHandle == IntPtr.Zero) continue;
                ShowWindow(other.MainWindowHandle, 9);
                SetForegroundWindow(other.MainWindowHandle);
            }
        }

        [DllImport("user32.dll")] private static extern bool ShowWindow(IntPtr window, int how);
        [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr window);
        [DllImport("dwmapi.dll")] private static extern int DwmSetWindowAttribute(IntPtr window, int what, ref int value, int size);
    }
}
