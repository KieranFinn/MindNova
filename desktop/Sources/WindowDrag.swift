import AppKit

/// 拖动窗口。界面铺满了整个窗口，网页会把鼠标全部接走，系统自带的“按住标题栏拖动”因此不起作用，要自己接上：
/// - 最上面一条盖着 DragStrip，不管界面在显示什么都能拖；
/// - 标题那一行的空白处由界面发现按下，再告诉这里（见 frontend/src/shared/shell.ts）。
@MainActor
final class WindowDrag {
    private weak var window: NSWindow?
    private var monitor: Any?
    private var lastPress: NSEvent?
    /// 自动测试时换掉：系统只认真实的鼠标，模拟的按下拖不动窗口。
    var begin: (NSEvent) -> Void

    init(_ window: NSWindow) {
        self.window = window
        begin = { [weak window] in window?.performDrag(with: $0) }
        // 界面的消息会晚一点点到，所以先记住是哪一下按下的
        monitor = NSEvent.addLocalMonitorForEvents(matching: .leftMouseDown) { [weak self] event in
            self?.lastPress = event
            return event
        }
    }

    /// 界面说：这一下按在标题栏的空白处。
    func pressedInPage() {
        guard let press = lastPress, press.window === window else { return }
        pressed(press)
    }

    func pressed(_ event: NSEvent) {
        if event.clickCount == 2 { doubleClicked() } else { begin(event) }
    }

    /// 双击标题栏做什么，照系统设置里选的来。
    private func doubleClicked() {
        switch UserDefaults.standard.string(forKey: "AppleActionOnDoubleClick") {
        case "None": break
        case "Minimize": window?.performMiniaturize(nil)
        default: window?.performZoom(nil)
        }
    }
}

/// 盖在界面最上面的透明一条，和系统标题栏一样高。
final class DragStrip: NSView {
    private let drag: WindowDrag

    init(_ drag: WindowDrag) {
        self.drag = drag
        super.init(frame: .zero)
    }

    required init?(coder: NSCoder) { fatalError("只在代码里创建") }

    override func mouseDown(with event: NSEvent) { drag.pressed(event) }
    /// 窗口在后面时，按住也能直接拖，不用先点一下。
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
}
