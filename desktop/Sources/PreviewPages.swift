import CryptoKit
@preconcurrency import WebKit

/// 由主界面将一个已整理的页面暂存到内存。只有不透明来源的子框架能消费这张一次性票据。
/// 不用 srcdoc（会继承主界面脚本策略），也不将回答写入临时文件或通用的 /api 路由。
@MainActor
final class PreviewPages: NSObject, WKURLSchemeHandler {
    static let scheme = "mindnova-preview"
    static let registration = "/_inline/page"
    private struct Page: Decodable {
        let html: String
        let scripts: [String]
        let handlers: [String]
    }
    private struct Pending {
        let document: Data
        let policy: String
    }
    private var pages: [String: Pending] = [:]

    private static func hashes(_ blocks: [String]) -> String {
        Set(blocks.map { "'sha256-" + Data(SHA256.hash(data: Data($0.utf8))).base64EncodedString() + "'" })
            .sorted().joined(separator: " ")
    }

    func register(_ request: URLRequest) -> Data? {
        guard request.httpMethod == "POST", pages.count < 16,
              let body = request.httpBody, body.count <= 3_145_728,
              let page = try? JSONDecoder().decode(Page.self, from: body),
              page.html.hasPrefix("<!DOCTYPE html>"), page.html.utf8.count <= 1_048_576,
              (1...64).contains(page.scripts.count), page.handlers.count <= 96 else { return nil }
        let actions = page.handlers.isEmpty ? "'none'" : "'unsafe-hashes' " + Self.hashes(page.handlers)
        let policy = "default-src 'none'; base-uri 'none'; form-action 'none'; "
            + "connect-src 'none'; object-src 'none'; frame-src 'none'; child-src 'none'; worker-src 'none'; "
            + "img-src data: blob:; media-src data: blob:; font-src data:; style-src 'unsafe-inline'; "
            + "script-src " + Self.hashes(page.scripts) + "; script-src-attr " + actions
        let address = "\(Self.scheme)://isolated/\(UUID().uuidString.lowercased())"
        // 规范化后首个字符集标签由本地解析器添加。元标签和响应头并用，沙箱也由 iframe 强制。
        var html = page.html
        guard let charset = html.range(of: #"<meta charset="utf-8">"#) else { return nil }
        html.insert(contentsOf: "<meta http-equiv=\"Content-Security-Policy\" content=\"\(policy)\">", at: charset.upperBound)
        pages[address] = Pending(document: Data(html.utf8), policy: "sandbox allow-scripts allow-forms; " + policy)
        DispatchQueue.main.asyncAfter(deadline: .now() + 15) { [weak self] in
            self?.pages.removeValue(forKey: address)
        }
        return Data(address.utf8)
    }

    func recognizes(_ url: URL) -> Bool {
        url.scheme == Self.scheme && pages[url.absoluteString] != nil
    }

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard task.request.httpMethod == "GET", let url = task.request.url,
              let page = pages.removeValue(forKey: url.absoluteString) else {
            return task.didFailWithError(URLError(.noPermissionsToReadFile))
        }
        let headers = [
            "Content-Type": "text/html; charset=utf-8",
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": page.policy,
            "Referrer-Policy": "no-referrer",
            "X-DNS-Prefetch-Control": "off",
            "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=(), "
                + "display-capture=(), clipboard-read=(), clipboard-write=(), fullscreen=(), autoplay=()",
        ]
        guard let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: headers)
            else { return task.didFailWithError(URLError(.cannotParseResponse)) }
        task.didReceive(response)
        task.didReceive(page.document)
        task.didFinish()
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}
}
