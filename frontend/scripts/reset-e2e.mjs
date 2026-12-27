import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const data = process.env.MINDNOVA_RECORD_DIR ?? path.resolve(process.cwd(), '../data');
mkdirSync(data, { recursive: true });
for (const suffix of ['', '-shm', '-wal', '-journal']) {
  rmSync(path.join(data, `e2e.db${suffix}`), { force: true });
}
// 从离线演示开始；测试过程中换成的“真模型”也只是本机上的假供应商
writeFileSync(path.join(data, 'e2e-model.json'), JSON.stringify({
  provider: 'fake', model: 'deepseek-flash', base_url: 'https://api.deepseek.com', api_key: null,
}));
