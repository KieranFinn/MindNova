import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { figureBundles } from './scripts/figureBundles.mjs'

export default defineConfig({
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
