import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { figureBundles } from './scripts/figureBundles.mjs'

// 构建脚本只需要这两项环境变量，类型声明限制在本配置内。
declare const process: { env: { MINDNOVA_TEST_BROWSER?: string; ENGINE_PORT?: string } }

export default defineConfig(({ mode }) => ({
  plugins: [react(), figureBundles(), {
    // Mac 和 Android 的系统浏览器均可用 WOFF2，打包时省去成对的旧格式副本。
    name: 'mindnova-native-fonts',
    enforce: 'pre',
    apply: (_, env) => env.command === 'build' && (env.mode === 'mac' || env.mode === 'android'),
    transform(css, id) {
      if (id.endsWith('/katex/dist/katex.min.css')) {
        return css.replace(/(src:url\([^)]+\.woff2\) format\("woff2"\)),[^;}]+/g, '$1')
      }
    },
  }],
  // 稳定的依赖单独复用，图示、公式、高亮和单文件导出分别按需加载。
  build: {
    rollupOptions: {
      input: mode === 'mac' ? { main: 'index.html', companion: 'companion.html' } : undefined,
      output: {
        // 单独加载桌宠时也能复用 UI 运行时，不带入整套图谱和正文渲染。
        manualChunks(id) {
          if (/\/node_modules\/(react|react-dom|scheduler|zustand|use-sync-external-store)\//.test(id)
              || id.includes('commonjsHelpers.js')) return 'ui';
          if (id.includes('/node_modules/@xyflow/')) return 'graph';
          if (/\/node_modules\/(react-markdown|remark-gfm)\//.test(id)) return 'markdown';
        },
      },
    },
  },
  server: {
    port: 5173,
    // 测试进行中别让另一个窗口的改动热更新进来，中途清掉正在操作的对话框。
    ...(process.env.MINDNOVA_TEST_BROWSER ? { hmr: false, watch: null } : {}),
    proxy: {
      '/api': {
        target: `http://127.0.0.1:${process.env.ENGINE_PORT ?? 8000}`,
        changeOrigin: true,
      },
    },
  },
}))
