import { defineConfig } from '@playwright/test';
import path from 'node:path';

const databasePath = path.resolve(process.cwd(), '../data/e2e.db');
const modelSettingsPath = path.resolve(process.cwd(), '../data/e2e-model.json');
// 和 scripts/dev.py 用的端口错开：开着网页调试版也能跑测试
const pagePort = process.env.E2E_PAGE_PORT ?? '5273';
const enginePort = process.env.E2E_ENGINE_PORT ?? '8100';

// 没设语言环境的 Linux 上，浏览器认不出中文文件名，下载下来都叫 download
if (process.platform === 'linux') process.env.LC_ALL ||= 'C.UTF-8';

export default defineConfig({
  testDir: './e2e',
  timeout: 45_000,
  expect: { timeout: 12_000 },
  // 每条测试用自己的区域和自己的浏览器环境，互不影响，可以同时跑
  fullyParallel: true,
  workers: process.env.CI ? 2 : 4,
  projects: [
    { name: 'first-run', testMatch: 'first-run.spec.ts' },
    { name: 'main', testMatch: ['workbench.spec.ts', 'experience.spec.ts', 'replay.spec.ts', 'capsule.spec.ts', 'instant.spec.ts', 'relations.spec.ts', 'merge.spec.ts', 'update.spec.ts', 'hints.spec.ts', 'context.spec.ts', 'aside.spec.ts'], dependencies: ['first-run'] },
    // 会改动全局的模型设置，等别人都跑完再跑
    { name: 'settings', testMatch: 'model-settings.spec.ts', dependencies: ['main'] },
    // 测快慢要独占电脑，和别的测试一起跑就量不准
    { name: 'speed', testMatch: 'speed.spec.ts', dependencies: ['settings'] },
  ],
  reporter: [['list']],
  use: {
    baseURL: `http://127.0.0.1:${pagePort}`,
    // 预装了别的浏览器的机器，从外面告诉它在哪
    launchOptions: { executablePath: process.env.MINDNOVA_CHROMIUM || undefined },
    viewport: { width: 1440, height: 960 },
    actionTimeout: 12_000,
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
  webServer: [
    {
      command: `../backend/.venv/bin/uvicorn app.main:app --app-dir ../backend --host 127.0.0.1 --port ${enginePort}`,
      url: `http://127.0.0.1:${enginePort}/health`,
      timeout: 120_000,
      reuseExistingServer: false,
      env: {
        // 不读 backend/.env，也不带上本人电脑里的密钥：测试绝不能花到真钱
        ENV_FILE: '', LLM_PROVIDER: '', DEEPSEEK_API_KEY: '', OPENAI_API_KEY: '',
        DATABASE_URL: `sqlite+aiosqlite:///${databasePath}`,
        MODEL_SETTINGS_PATH: modelSettingsPath,
        FAKE_CHUNK_DELAY: '0.01',
      },
    },
    {
      command: `npm run dev -- --port ${pagePort} --strictPort`,
      url: `http://127.0.0.1:${pagePort}`,
      env: { ENGINE_PORT: enginePort },
      timeout: 120_000,
      reuseExistingServer: false,
    },
  ],
});
