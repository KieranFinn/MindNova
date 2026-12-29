/** 给调试包内原有引擎提供固定的合成输入。只监听本机，拒绝其他问题和额外调用。 */
import { createServer } from 'node:http';
import { once } from 'node:events';
import { htmlAnswer, htmlQuestion } from './android-html.mjs';
import { figureQuestion, figureReply } from './android-figure.mjs';

export const modelName = 'android-loopback';
export const questions = [
  ['固定电压时，为什么串联电阻增加会使电流下降？', '串联后的总电阻变大。'],
  ['验证电压固定时，并联支路数量加倍会怎样影响电流？', '并联支路能同时导电。'],
];
export const checkText = '只回复两个字：正常';
export const exampleKey = 'android-synthetic-only';
export const verify = '保持电压不变，每次只改一项，预测电流再核对。';

function report(prompt) {
  const sides = JSON.parse(prompt)['先后两侧'];
  if (sides?.length !== 2 || !sides.every((row, i) => row.问题 === questions[i][0]
    && row.回答节选 === questions[i][1] && row.回答编号) || sides[0].回答编号 === sides[1].回答编号) {
    throw Error('报告未带上刚提交的两处依据');
  }
  return JSON.stringify({
    overview: '合成测试材料，比较串联和并联。',
    insight: {
      discovery: '固定电压时，电阻连接方式改变会影响总电流。',
      known: sides[0].回答节选, added: '对照另一侧：' + sides[1].回答节选,
      limit: '各个元件的电阻必须保持稳定。', verify,
      source_ids: sides.map(row => row.回答编号),
    },
  });
}

function output(body, n) {
  if (body.model !== modelName || !body.stream) throw Error('请求参数不符');
  const last = body.messages.at(-1);
  if (last.role !== 'user') throw Error('缺少本次问题');
  if (n === 0 && last.content === checkText) return '正常';
  if ((n === 1 || n === 2) && last.content === questions[n - 1][0]) return questions[n - 1][1];
  if (n === 3 && body.messages[0].role === 'system'
    && body.messages[0].content.startsWith('BIGBANG_JSON\n')) return report(last.content);
  if (n === 4 && last.content === htmlQuestion) return htmlAnswer;
  if (n >= 5 && n < 9) return figureReply(body, n - 5);
  throw Error('不在本次合成材料中');
}

export function localPort(value) {
  if (value === undefined) return 0;
  if (!/^[1-9]\d{0,4}$/.test(value) || Number(value) > 65535) throw Error('本机端口必须是 1 至 65535 的整数');
  return Number(value);
}

export async function startModel() {
  const counts = { denied: 0, accepted: 0, unexpected: 0 };
  // 独立计数，已完成的问答各允许一次本机补全。
  const predictions = new Set();
  const sources = new Map([[2, questions[0][0]], [3, questions[1][0]], [5, htmlQuestion], [6, figureQuestion]]);
  const server = createServer(async (req, res) => {
    try {
      if (req.method !== 'POST' || req.url !== '/v1/chat/completions') throw Error();
      let source = '';
      req.setEncoding('utf8');
      for await (const chunk of req) {
        source += chunk;
        if (source.length > 64_000) throw Error();
      }
      if (req.headers.authorization !== 'Bearer ' + exampleKey) {
        counts.denied++;
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'synthetic rejection' } }));
        return;
      }
      const body = JSON.parse(source);
      const predict = body.messages?.[0]?.role === 'system' && body.messages[0].content.startsWith('INTENT_CHAT_JSON\n');
      if (predict) {
        const input = sources.get(counts.accepted);
        if (body.model !== modelName || !body.stream || !input || predictions.has(input)
          || !body.messages.at(-1).content.includes(input)) throw Error('补全没有对应的本轮问题');
        predictions.add(input);
      }
      const text = predict ? JSON.stringify({ completion: '' }) : output(body, counts.accepted);
      if (typeof text !== 'string' || !text) throw Error('合成回答不能为空');
      if (!predict) counts.accepted++;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const frame = (delta, finish_reason) => 'data: ' + JSON.stringify({
        id: 'example', object: 'chat.completion.chunk', model: modelName, created: 0,
        choices: [{ index: 0, delta, finish_reason }],
      }) + '\n\n';
      res.end(frame({ content: text }, null) + frame({}, 'stop') + 'data: [DONE]\n\n');
    } catch {
      counts.unexpected++;
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end('{"error":{"message":"unexpected fixture request"}}');
    }
  });
  server.listen(localPort(process.env.MINDNOVA_ANDROID_MODEL_PORT), '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  return {
    port, address: 'http://127.0.0.1:' + port + '/v1', counts, predictions,
    async close() {
      const closed = once(server, 'close');
      server.close();
      server.closeAllConnections();
      await closed;
    },
  };
}
