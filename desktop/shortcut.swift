import AppKit

// 在桌面放一个打开应用的图标，和访达里“制作替身”是一回事。
//     shortcut <应用> <放替身的文件夹>
// 应用本身装在「应用程序」里，不直接放桌面：桌面在用 iCloud 同步，整个应用传来传去，签名会坏。

let target = URL(fileURLWithPath: CommandLine.arguments[1])
let alias = URL(fileURLWithPath: CommandLine.arguments[2])
    .appendingPathComponent(target.deletingPathExtension().lastPathComponent)

if FileManager.default.fileExists(atPath: alias.path) {
    // 只替换以前放的替身；同名的别的东西一律不动
    guard try alias.resourceValues(forKeys: [.isAliasFileKey]).isAliasFile == true else {
        // 应用已经装好了，少一个图标不算没装成
        print("桌面上已经有一个叫「\(alias.lastPathComponent)」的东西，没有动它，所以没放图标。应用在「应用程序」里")
        exit(0)
    }
    try FileManager.default.removeItem(at: alias)
}
let bookmark = try target.bookmarkData(options: .suitableForBookmarkFile, includingResourceValuesForKeys: nil, relativeTo: nil)
try URL.writeBookmarkData(bookmark, to: alias)
NSWorkspace.shared.setIcon(NSWorkspace.shared.icon(forFile: target.path), forFile: alias.path)
print("已放到桌面：\(alias.lastPathComponent)")
