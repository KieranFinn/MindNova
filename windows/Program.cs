using System;
using System.Threading;
using System.Windows.Forms;

namespace DeepMindQuery
{
    internal static class Program
    {
        [STAThread]
        private static void Main()
        {
            // 同时只开一个：两个窗口写同一份对话会互相打架
            using (var only = new Mutex(true, "DeepMindQuery.SingleWindow", out var first))
            {
                if (!first)
                {
                    MainForm.ShowExisting();
                    return;
                }
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                Application.Run(new MainForm());
                GC.KeepAlive(only);
            }
        }
    }
}
