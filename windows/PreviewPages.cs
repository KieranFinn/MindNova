using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;

namespace DeepMindQuery
{
    /// <summary>只在内存中交付一次的预览页。由 UI 线程登记、取走和过期清理。</summary>
    internal sealed class PreviewPages : IDisposable
    {
        private const string Origin = "https://mindnova-preview.invalid/";
        private const string Charset = "<meta charset=\"utf-8\">";
        private const int Limit = 3 * 1024 * 1024;
        private readonly JavaScriptSerializer parser = new JavaScriptSerializer { MaxJsonLength = Limit };
        private readonly Dictionary<string, Page> pages = new Dictionary<string, Page>();
        private readonly Timer cleanup = new Timer { Interval = 1000 };

        private sealed class Page
        {
            internal readonly DateTime Expires = DateTime.UtcNow.AddSeconds(15);
            internal readonly byte[] Bytes;
            internal readonly string Policy;
            internal Page(string html, string policy)
            {
                var start = html.IndexOf(Charset, StringComparison.Ordinal) + Charset.Length;
                var meta = "<meta http-equiv=\"Content-Security-Policy\" content=\"" + policy + "\">";
                Bytes = Encoding.UTF8.GetBytes(html.Insert(start, meta));
                Policy = policy;
            }
        }

        internal void Attach(CoreWebView2 core)
        {
            cleanup.Tick += (_, __) => Prune();
            core.NavigationStarting += (_, __) => Clear();
            core.FrameNavigationStarting += (_, e) =>
            {
                if (!pages.TryGetValue(e.Uri, out var page) || page.Expires <= DateTime.UtcNow) e.Cancel = true;
            };
            core.AddWebResourceRequestedFilter(Origin + "*", CoreWebView2WebResourceContext.All,
                CoreWebView2WebResourceRequestSourceKinds.All);
            core.WebResourceRequested += (_, e) =>
            {
                var uri = e.Request.Uri;
                if (e.Request.Method != "GET" || e.ResourceContext != CoreWebView2WebResourceContext.Document ||
                    !pages.TryGetValue(uri, out var page) || page.Expires <= DateTime.UtcNow)
                {
                    e.Response = core.Environment.CreateWebResourceResponse(null, 404, "Not Found", "Cache-Control: no-store");
                    return;
                }
                pages.Remove(uri);
                e.Response = core.Environment.CreateWebResourceResponse(new MemoryStream(page.Bytes, false), 200, "OK",
                    "Content-Type: text/html; charset=utf-8\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\n" +
                    "X-Content-Type-Options: nosniff\r\nContent-Security-Policy: sandbox allow-scripts allow-forms; " + page.Policy);
            };
        }

        private static string Hashes(object[] blocks)
        {
            using var sha = SHA256.Create();
            return string.Join(" ", blocks.Select(block => "'sha256-" +
                Convert.ToBase64String(sha.ComputeHash(Encoding.UTF8.GetBytes((string)block))) + "'").Distinct());
        }

        internal string? Register(string body)
        {
            Prune();
            if (pages.Count >= 16 || body.Length > Limit || Encoding.UTF8.GetByteCount(body) > Limit) return null;
            Dictionary<string, object>? data;
            try { data = parser.Deserialize<Dictionary<string, object>>(body); }
            catch (ArgumentException) { return null; }
            catch (InvalidOperationException) { return null; }
            if (data == null || !data.TryGetValue("html", out var source) || !(source is string html) ||
                !html.StartsWith("<!DOCTYPE html>", StringComparison.Ordinal) || !html.Contains(Charset) ||
                Encoding.UTF8.GetByteCount(html) > 1024 * 1024 ||
                !data.TryGetValue("scripts", out var code) || !(code is IList rawScripts) ||
                !data.TryGetValue("handlers", out var attrs) || !(attrs is IList rawHandlers) ||
                rawScripts.Count < 1 || rawScripts.Count > 64 || rawHandlers.Count > 96) return null;
            var scripts = rawScripts.Cast<object>().ToArray();
            var handlers = rawHandlers.Cast<object>().ToArray();
            if (scripts.Concat(handlers).Any(value => !(value is string))) return null;
            var actions = handlers.Length == 0 ? "'none'" : "'unsafe-hashes' " + Hashes(handlers);
            var policy = "default-src 'none'; base-uri 'none'; form-action 'none'; connect-src 'none'; " +
                "frame-src 'none'; child-src 'none'; object-src 'none'; worker-src 'none'; " +
                "img-src data: blob:; media-src data: blob:; font-src data:; style-src 'unsafe-inline'; " +
                "script-src " + Hashes(scripts) + "; script-src-attr " + actions;
            var url = Origin + Guid.NewGuid().ToString("D");
            pages.Add(url, new Page(html, policy));
            cleanup.Start();
            return url;
        }

        private void Prune()
        {
            var now = DateTime.UtcNow;
            foreach (var pair in pages.ToArray()) if (now >= pair.Value.Expires) pages.Remove(pair.Key);
            if (pages.Count == 0) cleanup.Stop();
        }

        private void Clear() { pages.Clear(); cleanup.Stop(); }
        public void Dispose() { Clear(); cleanup.Dispose(); }
    }
}
