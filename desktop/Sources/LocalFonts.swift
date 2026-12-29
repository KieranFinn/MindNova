import AppKit
import UniformTypeIdentifiers

/// 按需提供可见的字体族，不提供文件目录或字体数据。只供主窗口的外观设置读取。
@MainActor
enum LocalFonts {
    static let path = "/_inline/font-families"
    static func catalog() -> Data {
        let manager = NSFontManager.shared
        let rows = manager.availableFontFamilies.compactMap { name -> [String: String]? in
            guard !name.hasPrefix("."), !name.isEmpty, name.count <= 120 else { return nil }
            let title = manager.localizedName(forFamily: name, face: nil)
            return ["name": name, "title": title.isEmpty ? name : title]
        }
        return (try? JSONSerialization.data(withJSONObject: rows)) ?? Data("[]".utf8)
    }
}

/// WebKit 不向宿主提供 input.accept。主文档只有显式点选字体时才允许选择字体文件。
enum LocalFilePurpose {
    case research, font
    private var extensions: [String] {
        self == .font ? ["ttf", "otf", "woff", "woff2"] : ["json"]
    }
    private var limit: Int { self == .font ? 48 * 1024 * 1024 : 512 * 1024 }
    var warning: String {
        self == .font ? "请选择 48 MiB 以内的 TTF、OTF、WOFF 或 WOFF2 字体。" : "请选择 512 KiB 以内的非空 JSON 文件。"
    }
    @MainActor func panel() -> NSOpenPanel {
        let panel = NSOpenPanel()
        panel.message = self == .font ? "为 MindNova 添加本机字体。\(warning)" :
            "选择一个本机 MTL 0.1 研究文件，预览后再决定是否接入。仅支持 512 KiB 以内的 JSON。"
        panel.prompt = "选取"
        panel.allowedContentTypes = extensions.compactMap { UTType(filenameExtension: $0) }
        panel.allowsMultipleSelection = false
        panel.canChooseDirectories = false
        panel.resolvesAliases = false
        return panel
    }
    func accepts(_ url: URL) -> Bool {
        guard url.isFileURL, extensions.contains(url.pathExtension.lowercased()),
              let info = try? url.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey]),
              info.isRegularFile == true, info.isSymbolicLink == false,
              let size = info.fileSize, size > 0, size <= limit else { return false }
        return true
    }
}
