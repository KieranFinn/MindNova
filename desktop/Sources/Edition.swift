import Foundation

/// 预览版在编译时确定身份。启动主引擎、备份和恢复时都从同一处取得独立目录。
enum Edition {
    #if MINDNOVA_PREVIEW
    static let preview = true
    #else
    static let preview = false
    #endif
    static let name = preview ? "MindNova 图示预览" : "MindNova"

    static var data: URL {
        if preview {
            return FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
                .appendingPathComponent(name, isDirectory: true)
        }
        return FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".deepmind-query")
    }

    static func environment(_ base: [String: String], serving: Bool) -> [String: String] {
        if !preview {
            return serving ? base.merging(["UPDATE_PLATFORM": "mac"]) { $1 } : base
        }
        return isolated(at: data, inheriting: base)
    }

    static func isolated(at directory: URL, inheriting base: [String: String]) -> [String: String] {
        let safe = base.filter { ["LANG", "LC_ALL", "LC_CTYPE", "TMPDIR", "TZ"].contains($0.key) }
        return safe.merging([
            "HOME": directory.path, "PATH": "/usr/bin:/bin:/usr/sbin:/sbin",
            "DATABASE_URL": "sqlite+aiosqlite:///" + directory.appendingPathComponent("preview.db").path,
            "MODEL_SETTINGS_PATH": directory.appendingPathComponent("model.json").path,
            "UPDATE_DIR": directory.appendingPathComponent("updates").path,
            "UPDATE_PLATFORM": "", "UPDATE_URL": "http://127.0.0.1:9/none", "ENV_FILE": "",
            // 键存在但为空，引擎就不会再向登录 shell 索取。界面仍可保存预览版自己的配置。
            "OPENAI_API_KEY": "", "OPENAI_BASE_URL": "", "DEEPSEEK_API_KEY": "", "LLM_PROVIDER": "",
        ]) { $1 }
    }
}
