import { defineConfig } from '@playwright/test';
import path from 'node:path';

const recording = process.env.MINDNOVA_RECORD_DIR;
// 输出目录负责隔离测试数据。录像必须由本次检查另行选择。
const policy = process.env.MINDNOVA_E2E_VIDEO;
const video = policy === 'on' || policy === 'retain-on-failure' ? policy : 'off';
const data = recording ?? path.resolve(process.cwd(), '../data');
const databasePath = path.join(data, 'e2e.db');
const modelSettingsPath = path.join(data, 'e2e-model.json');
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
    // 新增的普通测试自动进入主组。独占环境的测试按后面的依赖顺序运行。
    { name: 'main', testMatch: '**/*.spec.ts',
      testIgnore: ['first-run.spec.ts', 'model-settings.spec.ts', 'model-profiles.spec.ts', 'chat-quick.spec.ts', 'intent.spec.ts', 'speed.spec.ts'], dependencies: ['first-run'] },
    // 会改动全局的模型设置，等别人都跑完再跑
    { name: 'settings', testMatch: 'model-settings.spec.ts', dependencies: ['main'] },
    { name: 'profiles', testMatch: 'model-profiles.spec.ts', dependencies: ['settings'] },
    { name: 'quick', testMatch: 'chat-quick.spec.ts', dependencies: ['profiles'] },
    { name: 'intent', testMatch: 'intent.spec.ts', dependencies: ['quick'] },
    // 测快慢要独占电脑，和别的测试一起跑就量不准
    { name: 'speed', testMatch: 'speed.spec.ts', dependencies: ['intent'] },
  ],
  reporter: recording ? [['list'], ['json', { outputFile: path.join(recording, 'playwright.json') }]] : [['list']],
  outputDir: recording ? path.join(recording, 'browser') : undefined,
  preserveOutput: video === 'on' ? 'always' : 'failures-only',
  use: {
    baseURL: `http://127.0.0.1:${pagePort}`,
    // 预装了别的浏览器的机器，从外面告诉它在哪
    launchOptions: { executablePath: process.env.MINDNOVA_CHROMIUM || undefined },
    viewport: { width: 1440, height: 960 },
    actionTimeout: 12_000,
    screenshot: 'only-on-failure',
    video: video === 'off' ? 'off' : { mode: video, size: { width: 1440, height: 960 } },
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
        ENV_FILE: '', LLM_PROVIDER: '', DEEPSEEK_API_KEY: '', OPENAI_API_KEY: '', OPENAI_BASE_URL: '',
        DATABASE_URL: `sqlite+aiosqlite:///${databasePath}`,
        MODEL_SETTINGS_PATH: modelSettingsPath,
        FAKE_CHUNK_DELAY: '0.01',
      },
    },
    {
      command: `npm run dev -- --port ${pagePort} --strictPort`,
      url: `http://127.0.0.1:${pagePort}`,
      env: { ENGINE_PORT: enginePort, MINDNOVA_TEST_BROWSER: '1' },
      timeout: 120_000,
      reuseExistingServer: false,
    },
  ],
});
