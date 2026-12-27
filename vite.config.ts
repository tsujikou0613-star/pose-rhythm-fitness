import { defineConfig } from 'vitest/config';

// GitHub Pages のプロジェクトサイト（/リポジトリ名/ 配下）で動かすため、
// デプロイ時は環境変数 BASE_PATH に "/リポジトリ名/" を渡す（GitHub Actions が自動設定）。
// ローカル開発では "/" になる。
export default defineConfig({
  base: process.env.BASE_PATH ?? '/',
  worker: {
    format: 'es',
  },
  build: {
    target: 'es2022',
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});
