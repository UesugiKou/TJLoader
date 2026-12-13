import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import path from 'path';
import { readFileSync } from 'node:fs';

// 构建时注入版本信息（src/config/appVersion.ts 使用）：
// - __APP_VERSION__：package.json 的 version，发版时由 scripts/bump-version.mjs 统一递增。
// - __APP_COMMIT_SHA__：CI 由 VITE_APP_COMMIT_SHA 传入（github.sha）；本地构建为 'dev'。
// - __APP_BUILD_TIME__：构建时刻（ISO），预览通道更新比较用构建时间而非 SHA，
//   避免清单文件滞后造成误报。
const pkgVersion: string = JSON.parse(
  readFileSync(new URL('./package.json', import.meta.url), 'utf-8')
).version as string;
const appCommitSha: string =
  process.env.VITE_APP_COMMIT_SHA || process.env.GITHUB_SHA || 'dev';
const appBuildTime: string = new Date().toISOString();

// https://vite.dev/config/
// https://vite.dev/guide/build.html
export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(pkgVersion),
    __APP_COMMIT_SHA__: JSON.stringify(appCommitSha),
    __APP_BUILD_TIME__: JSON.stringify(appBuildTime),
  },
  plugins: [vue()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  build: {
    // @ionic/vue + @ionic/core web component runtime is ~1,111 kB minified (~231 kB gzipped,
    // well under 500 kB gzipped). Raising the raw warning threshold avoids false-positive
    // warnings from the Ionic framework chunk while keeping app and Vue chunks tiny.
    chunkSizeWarningLimit: 1200,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) {
            return undefined;
          }

          // Vue core ecosystem (vue, @vue/*, vue-router, pinia)
          if (
            id.includes('/node_modules/vue/') ||
            id.includes('/node_modules/@vue/') ||
            id.includes('/node_modules/vue-router/') ||
            id.includes('/node_modules/pinia/') ||
            id.includes('/node_modules/vue-demi/')
          ) {
            return 'vendor-vue';
          }

          // Ionicons icon data
          if (id.includes('/node_modules/ionicons/')) {
            return 'vendor-ionicons';
          }

          // Ionic Vue & Ionic Core / Stencil runtime
          if (
            id.includes('/node_modules/@ionic/') ||
            id.includes('/node_modules/@stencil/')
          ) {
            return 'vendor-ionic';
          }

          // Capacitor native bridge & plugins
          if (id.includes('/node_modules/@capacitor/')) {
            return 'vendor-capacitor';
          }

          return 'vendor-misc';
        },
      },
    },
  },
  server: {
    host: true,
    port: 5173,
  },
});
