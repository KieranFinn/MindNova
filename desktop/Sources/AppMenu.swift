import AppKit

/// 菜单栏。快捷键照系统习惯来。
@MainActor
enum AppMenu {
    static func make(target: AppDelegate, main: MainWindow, data: DataActions) -> NSMenu {
        let page = #selector(AppDelegate.tellPage)
        let bar = NSMenu()

        add(Edition.name, to: bar, items: [
            item("关于 " + Edition.name, #selector(NSApplication.orderFrontStandardAboutPanel(_:))),
        ] + (Edition.preview ? [] : [item("检查更新…", page, "", target, command: "check-update")]) + [
            .separator(),
            item("设置…", page, ",", target, command: "settings"),
            .separator(),
            item("隐藏 " + Edition.name, #selector(NSApplication.hide), "h"),
            item("隐藏其他", #selector(NSApplication.hideOtherApplications), "h", modifiers: [.command, .option]),
            item("全部显示", #selector(NSApplication.unhideAllApplications)),
            .separator(),
            item("退出 " + Edition.name, #selector(NSApplication.terminate), "q"),
        ])
        add("文件", to: bar, items: [
            item("新建区域", page, "n", target, command: "new-region"),
            item("导出当前区域…", page, "e", target, command: "export"),
            .separator(),
            item("备份对话与研究…", #selector(DataActions.backUp(_:)), target: data),
            item("从备份恢复…", #selector(DataActions.restore(_:)), target: data),
            .separator(),
            item("关闭窗口", #selector(NSWindow.performClose), "w"),
        ])
        add("编辑", to: bar, items: [
            item("撤销", Selector(("undo:")), "z"),
            item("重做", Selector(("redo:")), "z", modifiers: [.command, .shift]),
            .separator(),
            item("剪切", #selector(NSText.cut), "x"),
            item("拷贝", #selector(NSText.copy(_:)), "c"),
            item("粘贴", #selector(NSText.paste), "v"),
            item("全选", #selector(NSText.selectAll), "a"),
            .separator(),
            item("查找当前对话…", page, "f", target, command: "find"),
            item("搜索全部对话…", page, "k", target, command: "search"),
            item("回到输入框", page, "l", target, command: "focus-composer"),
        ])
        add("显示", to: bar, items: [
            item("图谱", page, "1", target, command: "panel-graph"),
            item("学习记录", page, "2", target, command: "panel-knowledge"),
            .separator(),
            item("放大", #selector(AppDelegate.zoomIn), "=", target),
            item("缩小", #selector(AppDelegate.zoomOut), "-", target),
            item("实际大小", #selector(AppDelegate.zoomReset), "0", target),
            .separator(),
            item("重新载入", #selector(MainWindow.reload), "r", main),
            item("进入或退出全屏幕", #selector(NSWindow.toggleFullScreen), "f", modifiers: [.command, .control]),
        ])
        NSApp.windowsMenu = add("窗口", to: bar, items: [
            item("最小化", #selector(NSWindow.performMiniaturize), "m"),
            item("缩放", #selector(NSWindow.performZoom)),
        ])
        NSApp.helpMenu = add("帮助", to: bar, items: [
            item("打开数据文件夹", #selector(AppDelegate.openDataFolder), target: target),
            item("查看运行日志", #selector(AppDelegate.openLog), target: target),
        ])
        return bar
    }

    @discardableResult
    private static func add(_ title: String, to bar: NSMenu, items: [NSMenuItem]) -> NSMenu {
        let menu = NSMenu(title: title), holder = NSMenuItem()
        menu.items = items
        holder.submenu = menu
        bar.addItem(holder)
        return menu
    }

    private static func item(
        _ title: String, _ action: Selector, _ key: String = "", _ target: AnyObject? = nil,
        modifiers: NSEvent.ModifierFlags = .command, command: String? = nil
    ) -> NSMenuItem {
        let item = NSMenuItem(title: title, action: action, keyEquivalent: key)
        item.keyEquivalentModifierMask = modifiers
        item.target = target
        item.representedObject = command
        return item
    }

    private static func item(_ title: String, _ action: Selector, target: AnyObject) -> NSMenuItem {
        item(title, action, "", target)
    }
}
