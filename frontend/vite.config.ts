import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { figureBundles } from './scripts/figureBundles.mjs'

export default defineConfig({
  plugins: [react(), figureBundles()],
  // 稳定的依赖单独复用，图示、公式、高亮和单文件导出分别按需加载。
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          ui: ['react', 'react-dom'],
          graph: ['@xyflow/react'],
          markdown: ['react-markdown', 'remark-gfm'],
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
})
