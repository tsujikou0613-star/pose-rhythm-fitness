// node_modules の @mediapipe/tasks-vision から wasm を public/ にコピーする。
// パッケージのバージョンを上げたときに `npm run sync-assets` を実行し、結果をコミットする。
import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'node_modules', '@mediapipe', 'tasks-vision', 'wasm');
const dst = join(root, 'public', 'mediapipe', 'wasm');
mkdirSync(dst, { recursive: true });
// *_module_* は Web Worker（ES モジュール）から読むためのもの
for (const f of [
  'vision_wasm_internal.js',
  'vision_wasm_internal.wasm',
  'vision_wasm_module_internal.js',
  'vision_wasm_module_internal.wasm',
]) {
  copyFileSync(join(src, f), join(dst, f));
  console.log('copied', f);
}
