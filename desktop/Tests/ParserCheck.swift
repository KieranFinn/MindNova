import Foundation

/// 响应解析器的测试：不管数据被切成多碎，结果都一样；没收全的绝不当成完整的。
func checkParser() {
    func parse(_ text: String, pieces: Int, close: Bool = true) throws -> (status: Int, body: String, ended: Bool) {
        var parser = HTTPResponseParser(), events: [HTTPResponseParser.Event] = []
        let bytes = Data(text.utf8)
        for start in stride(from: 0, to: bytes.count, by: pieces) {
            events += try parser.feed(bytes.subdata(in: start..<min(start + pieces, bytes.count)))
        }
        if close { events += try parser.close() }
        var status = 0, body = Data(), ended = false
        for event in events {
            switch event {
            case .head(let code, _): status = code
            case .body(let part): body += part
            case .end: ended = true
            }
        }
        return (status, String(decoding: body, as: UTF8.self), ended)
    }

    let sized = "HTTP/1.1 200 OK\r\nContent-Length: 12\r\n\r\n中文内容"
    let chunked = "HTTP/1.1 201 Created\r\nTransfer-Encoding: chunked\r\n\r\n6\r\n中文\r\n7;x=1\r\n\r\nabc\r\n\r\n0\r\n\r\n"
    let open = "HTTP/1.1 200 OK\r\nX: a:b\r\n\r\n直到断开"
    for pieces in [1, 2, 3, 5, 1000] {
        expect(try! parse(sized, pieces: pieces) == (200, "中文内容", true), "按长度，每次 \(pieces) 字节")
        expect(try! parse(chunked, pieces: pieces) == (201, "中文\r\nabc\r\n", true), "分块，每次 \(pieces) 字节")
        expect(try! parse(open, pieces: pieces) == (200, "直到断开", true), "收到断开为止，每次 \(pieces) 字节")
    }
    expect(try! parse("HTTP/1.1 204 No Content\r\n\r\n", pieces: 4) == (204, "", true), "没有正文")
    expect(!(try! parse(String(chunked.dropLast(5)), pieces: 1000, close: false)).ended, "没收完就不能说结束")
    for broken in [
        String(sized.dropLast(1)), String(chunked.dropLast(5)), "HTTP/1.1 200 OK\r\nContent-Le",
        "HTTP/1.1 200 OK\r\nContent-Length: -1\r\n\r\n", "你好\r\n\r\n",
        "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\nzz\r\n",
    ] {
        expect((try? parse(broken, pieces: 1000)) == nil, "残缺或乱写的内容要报错：\(broken.prefix(30).debugDescription)")
    }
}
