import Foundation

/// 把引擎返回的 HTTP 响应拆成“头”和一段段正文。纯计算，不碰网络，所以能单独测试。
struct HTTPResponseParser {
    enum Event: Equatable {
        case head(status: Int, headers: [String: String])
        case body(Data)
        case end
    }

    /// 格式不对，或者没说完就断了。
    struct Broken: Error {}

    private enum State {
        case head
        case fixed(Int)  // 按长度收，还差多少字节
        case chunkSize, chunk(Int), chunkGap, trailer  // 分块收
        case untilClose  // 没说长度，收到断开为止
        case done
    }

    private var state = State.head
    private var buffer = Data()

    mutating func feed(_ data: Data) throws -> [Event] {
        buffer.append(data)
        var events: [Event] = []
        while try advance(&events) {}
        return events
    }

    /// 对方断开了。正文还没收全就算出错，不能把半截内容当成完整的。
    mutating func close() throws -> [Event] {
        switch state {
        case .done: return []
        case .untilClose:
            state = .done
            return [.end]
        default: throw Broken()
        }
    }

    /// 往前走一步，返回还能不能继续走。
    private mutating func advance(_ events: inout [Event]) throws -> Bool {
        switch state {
        case .head:
            guard let text = take(through: "\r\n\r\n") else { return false }
            let (status, headers) = try Self.head(text)
            events.append(.head(status: status, headers: headers))
            if headers["transfer-encoding"]?.lowercased().contains("chunked") == true {
                state = .chunkSize
            } else if let length = headers["content-length"] {
                guard let count = Int(length), count >= 0 else { throw Broken() }
                state = .fixed(count)
            } else {
                state = status == 204 || status == 304 ? .fixed(0) : .untilClose
            }
        case .fixed(0):
            finish(&events)
            return false
        case .fixed(let left):
            guard let part = take(atMost: left) else { return false }
            events.append(.body(part))
            state = .fixed(left - part.count)
        case .chunkSize:
            guard let line = take(through: "\r\n") else { return false }
            let digits = line.prefix { $0 != ";" }.trimmingCharacters(in: .whitespaces)
            guard let size = Int(digits, radix: 16), size >= 0 else { throw Broken() }
            state = size == 0 ? .trailer : .chunk(size)
        case .chunk(let left):
            guard let part = take(atMost: left) else { return false }
            events.append(.body(part))
            state = part.count == left ? .chunkGap : .chunk(left - part.count)
        case .chunkGap:
            guard let line = take(through: "\r\n") else { return false }
            guard line.isEmpty else { throw Broken() }
            state = .chunkSize
        case .trailer:
            guard let line = take(through: "\r\n") else { return false }
            if line.isEmpty {
                finish(&events)
                return false
            }
        case .untilClose:
            guard let part = take(atMost: .max) else { return false }
            events.append(.body(part))
        case .done:
            return false
        }
        return true
    }

    private mutating func finish(_ events: inout [Event]) {
        events.append(.end)
        state = .done
    }

    private mutating func take(through mark: String) -> String? {
        guard let range = buffer.range(of: Data(mark.utf8)) else { return nil }
        let text = String(decoding: buffer[buffer.startIndex..<range.lowerBound], as: UTF8.self)
        buffer = Data(buffer[range.upperBound...])
        return text
    }

    private mutating func take(atMost count: Int) -> Data? {
        guard !buffer.isEmpty else { return nil }
        let part = Data(buffer.prefix(count))
        buffer = Data(buffer.dropFirst(count))
        return part
    }

    private static func head(_ text: String) throws -> (Int, [String: String]) {
        var lines = text.components(separatedBy: "\r\n")
        let first = lines.removeFirst().split(separator: " ", maxSplits: 2)
        guard first.count >= 2, first[0].hasPrefix("HTTP/1."), let status = Int(first[1]) else { throw Broken() }
        var headers: [String: String] = [:]
        for line in lines {
            guard let colon = line.firstIndex(of: ":") else { throw Broken() }
            let name = line[..<colon].lowercased()
            let value = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
            headers[name] = headers[name].map { "\($0), \(value)" } ?? value
        }
        return (status, headers)
    }
}
