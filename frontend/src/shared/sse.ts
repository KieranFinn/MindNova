export interface SSEEvent {
  event: string;
  data: string;
}

/**
 * 逐帧读取服务端推送。
 *
 * 一帧可能被拆到几个网络包里，一个汉字也可能被从中间切开，所以先按流解码，
 * 再按空行分帧；最后一帧即使没有空行结尾也要处理。
 */
export async function readSSE(
  body: ReadableStream<Uint8Array>,
  onEvent: (event: SSEEvent) => void,
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  const dispatch = (frame: string) => {
    let event = 'message';
    const data: string[] = [];
    for (const line of frame.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
    }
    if (data.length) onEvent({ event, data: data.join('\n') });
  };

  const consume = () => {
    // 回车可能正好落在两个包之间，末尾单独的 \r 留到下一次再判断
    const pending = buffer.endsWith('\r') ? '\r' : '';
    const frames = (pending ? buffer.slice(0, -1) : buffer).replace(/\r\n/g, '\n').split('\n\n');
    buffer = (frames.pop() ?? '') + pending;
    frames.forEach(dispatch);
  };

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    consume();
  }
  buffer += decoder.decode();
  dispatch(buffer.replace(/\r\n?/g, '\n'));
}
