import { defineConfig } from 'vitest/config';

// GitHub Pages のプロジェクトサイト（/リポジトリ名/ 配下）で動かすため、
// デプロイ時は環境変数 BASE_PATH に "/リポジトリ名/" を渡す（GitHub Actions が自動設定）。
// ローカル開発では "/" になる。
// 画面に表示するビルド識別子（どの版が動いているかを実機で確かめるため）。
// 日本時間の「月日-時分」と、GitHub Actions ではコミットの先頭7文字。
const jst = new Date(Date.now() + 9 * 3600 * 1000).toISOString();
const buildId =
  `${jst.slice(5, 7)}${jst.slice(8, 10)}-${jst.slice(11, 13)}${jst.slice(14, 16)}` +
  (process.env.GITHUB_SHA ? ` ${process.env.GITHUB_SHA.slice(0, 7)}` : ' local');

export default defineConfig({
  define: {
    __BUILD_ID__: JSON.stringify(buildId),
  },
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
