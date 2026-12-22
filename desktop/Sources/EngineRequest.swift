import Foundation

/// 通过本机套接字向引擎发一次请求，收到一段就交出一段。
/// 套接字是一个只有本人能打开的文件，不是端口：不会和别的程序冲突，网页和其他电脑也连不进来。
///
/// 这里直接用系统最底层的接口。试过 Network 框架的 NWConnection：它会顺带判断网络通不通，
/// 连本机文件也偶尔报“网络已断开”。
@MainActor
final class EngineRequest {
    typealias Handler = (Result<HTTPResponseParser.Event, Error>) -> Void

    private let handler: Handler
    private var channel: DispatchIO?
    private var parser = HTTPResponseParser()
    private var finished = false

    init(socket path: String, request: URLRequest, handler: @escaping Handler) {
        self.handler = handler
        do {
            let descriptor = try Self.connect(to: path)
            channel = DispatchIO(type: .stream, fileDescriptor: descriptor, queue: .main) { _ in close(descriptor) }
        } catch {
            // 晚一步再报，让创建它的人先把它存好
            DispatchQueue.main.async { MainActor.assumeIsolated { self.fail(error) } }
            return
        }
        channel?.setLimit(lowWater: 1)  // 有一个字节就交出来，不攒着
        channel?.setLimit(highWater: 1 << 16)
        Self.encode(request).withUnsafeBytes { bytes in
            channel?.write(offset: 0, data: DispatchData(bytes: bytes), queue: .main) { [weak self] _, _, code in
                MainActor.assumeIsolated { if code != 0 { self?.fail(POSIXError(.init(rawValue: code) ?? .EIO)) } }
            }
        }
        channel?.read(offset: 0, length: .max, queue: .main) { [weak self] done, data, code in
            MainActor.assumeIsolated { self?.received(data.map { Data($0) } ?? Data(), closed: done || code != 0) }
        }
    }

    /// 断开连接。引擎会立刻停下手里的生成，并存好已经说出来的部分。
    func cancel() {
        finished = true
        channel?.close(flags: .stop)
        channel = nil
    }

    private func received(_ data: Data, closed: Bool) {
        guard !finished else { return }
        do {
            try parser.feed(data).forEach(deliver)
            if closed, !finished { try parser.close().forEach(deliver) }
        } catch {
            fail(error)
        }
    }

    private func deliver(_ event: HTTPResponseParser.Event) {
        guard !finished else { return }
        if event == .end { cancel() }
        handler(.success(event))
    }

    private func fail(_ error: Error) {
        guard !finished else { return }
        cancel()
        handler(.failure(error))
    }

    private static func connect(to path: String) throws -> Int32 {
        var address = sockaddr_un()
        address.sun_family = sa_family_t(AF_UNIX)
        let bytes = Array(path.utf8)
        guard bytes.count < MemoryLayout.size(ofValue: address.sun_path) else { throw POSIXError(.ENAMETOOLONG) }
        withUnsafeMutableBytes(of: &address.sun_path) { $0.copyBytes(from: bytes) }

        let descriptor = socket(AF_UNIX, SOCK_STREAM, 0)
        guard descriptor >= 0 else { throw POSIXError(.init(rawValue: errno) ?? .EIO) }
        // 引擎先断开时，不设这个的话整个应用会被系统直接结束
        var on: Int32 = 1
        setsockopt(descriptor, SOL_SOCKET, SO_NOSIGPIPE, &on, socklen_t(MemoryLayout.size(ofValue: on)))
        let result = withUnsafePointer(to: &address) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                Darwin.connect(descriptor, $0, socklen_t(MemoryLayout<sockaddr_un>.size))
            }
        }
        guard result == 0 else {
            let reason = errno
            close(descriptor)
            throw POSIXError(.init(rawValue: reason) ?? .EIO)
        }
        return descriptor
    }

    private static func encode(_ request: URLRequest) -> Data {
        let body = request.httpBody ?? Data()
        var target = "/"
        if let url = request.url, let parts = URLComponents(url: url, resolvingAgainstBaseURL: true) {
            target = parts.percentEncodedPath + (parts.percentEncodedQuery.map { "?\($0)" } ?? "")
        }
        var lines = [
            "\(request.httpMethod ?? "GET") \(target) HTTP/1.1",
            "Host: localhost", "Connection: close", "Content-Length: \(body.count)",
        ]
        for name in ["Accept", "Content-Type"] {
            if let value = request.value(forHTTPHeaderField: name) { lines.append("\(name): \(value)") }
        }
        return Data((lines.joined(separator: "\r\n") + "\r\n\r\n").utf8) + body
    }
}
