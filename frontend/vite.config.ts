import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  // 在自己电脑上打开，文件不走网络，大一点没关系；公式和代码高亮已经拆出去，用到才加载
  build: { chunkSizeWarningLimit: 600 },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: `http://127.0.0.1:${process.env.ENGINE_PORT ?? 8000}`,
        changeOrigin: true,
      },
    },
  },
})
