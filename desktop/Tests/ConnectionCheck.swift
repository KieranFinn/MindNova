import AppKit

extension AppCheck {
    /// 仅作用于直接读回测试数据的脚本。应用自己的 fetch 不变。
    /// 与主窗口的 transport 相同，只允许本窗口向本地引擎附上本次会话标识。
    static let testConnection = """
    const fetch = (path, init = {}) => {
      if (window !== window.top || location.origin !== 'dmq://localhost' ||
          typeof path !== 'string' || !path.startsWith('/api/v1/') || !window.__mindnovaClient) {
        throw Error('只允许从测试主窗口读回本机数据');
      }
      const headers = new Headers(init.headers);
      headers.set('X-MindNova-Client', window.__mindnovaClient);
      return window.fetch(path, {...init, headers});
    };

    """

    func checkBrokenPipe() async {
        await step("取消上次请求后，引擎仍在原进程中接收新请求") {
            guard let pid = enginePid(), pid > 1 else { return expect(false, "测试引擎不在") }
            let socket = engine.socket
            // 窗口刚好在回写时断开会触发 SIGPIPE。直接给本次测试的子进程发同一信号，
            // 避免用随机延迟赌时序。若因崩溃自动重启，即使下次读取成功也不能通过。
            guard kill(pid, SIGPIPE) == 0 else { return expect(false, "无法向测试引擎发送断管信号") }
            try await page("""
                const response = await fetch('/api/v1/regions', {cache:'no-store'});
                if (!response.ok || !Array.isArray((await response.json()).regions)) {
                    throw Error('断开上一条连接后，无法读取区域清单');
                }
                """)
            expect(engine.state == .ready && engine.socket == socket && enginePid() == pid, "引擎不应重启")
        }
    }
}
