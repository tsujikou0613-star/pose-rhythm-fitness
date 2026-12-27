# Pose Rhythm Fitness

スマホ（Android）のフロントカメラで手足を認識し、音楽に合わせて体を動かすリズムゲーム兼エクササイズゲームです。
ブラウザだけで動き、カメラ映像は端末の中でのみ処理されます（外部には送信しません）。

> **現在の実装状況：フェーズ1**
> カメラ起動、姿勢認識、半透明シルエットと手首・足首の発光、デバッグ表示、GitHub Pages への自動デプロイまで。
> キャリブレーション、ノーツ、判定、スコアはこれから実装します（下の「開発ロードマップ」参照）。

## ローカルでの起動方法

Node.js 22 以上が必要です。

```sh
npm install
npm run dev
```

- PC：表示された `http://localhost:5173/` を Chrome で開きます（Webカメラを使用）。
- デバッグ表示付き：`http://localhost:5173/?debug=1`

カメラは HTTPS か localhost でしか使えません。`npm run dev` が表示する `http://192.168.x.x:5173/` を
スマホで開いてもカメラは起動しないため、スマホでの確認は GitHub Pages に公開したものを使ってください。

| コマンド | 内容 |
| --- | --- |
| `npm run dev` | 開発サーバー |
| `npm test` | 単体テスト（Vitest） |
| `npm run build` | 型チェックと本番ビルド（`dist/`） |
| `npm run preview` | ビルド結果の確認 |
| `npm run sync-assets` | MediaPipe の wasm を `public/` にコピーし直す |

## GitHub Pages の公開手順

1. GitHub で空のリポジトリを作る（Public。無料プランの GitHub Pages は Public リポジトリが対象）。
2. このフォルダで次を実行して push する。

   ```sh
   git init -b main
   git add .
   git commit -m "Phase 1"
   git remote add origin https://github.com/<ユーザー名>/<リポジトリ名>.git
   git push -u origin main
   ```

3. GitHub のリポジトリ画面で **Settings → Pages → Build and deployment → Source** を **GitHub Actions** にする。
4. **Actions** タブで「Deploy to GitHub Pages」が成功するのを待つ（最初の push が手順3より先だった場合は、
   Actions タブから「Run workflow」で再実行する）。
5. `https://<ユーザー名>.github.io/<リポジトリ名>/` を開く。

以後は `main` に push するたびに自動でテスト・ビルド・公開されます。
ベースパス（`/<リポジトリ名>/`）は GitHub Actions がリポジトリ名から自動で設定するので、設定ファイルの書き換えは不要です。

## 遊び方（フェーズ1時点）

1. スマホの Chrome で公開URLを開き、「タップしてスタート」を押してカメラを許可する。
2. スマホを立てかけて 2m 以上離れ、全身を映す。
3. 画面に半透明の人型が表示され、両手首（水色）と両足首（ピンク）が光る。
   画面は鏡像なので、右手を上げると画面の右側が上がる。

## 設置のコツ

- スマホは**縦向き**で、腰〜胸の高さに、ほぼ垂直に立てかける（床置きで見上げる角度だと足が切れやすい）。
- **2〜3m** 離れ、頭の上と足の下に少し余白ができる位置に立つ。両腕を横に広げても画面に収まると理想的。
- 部屋を明るくし、窓や照明を背にしない（逆光だと認識が不安定になる）。
- 体の線が分かる服、背景と違う色の服だと認識が安定する。足首が隠れる長いスカートなどは避ける。
- 映る範囲にほかの人が入らないようにする（認識するのは1人だけ）。
- Chrome の画面の自動回転はオフ（縦固定）にしておく。
- 周りに物がないこと、床が滑らないことを確認する。

## デバッグ

URL パラメータで切り替えます。複数指定は `&` でつなぎます（例：`?debug=1&w=480&h=360`）。

| パラメータ | 内容 | 既定値 |
| --- | --- | --- |
| `debug=1` | fps、認識時間、手首・足首の信頼度、全関節点を表示 | オフ |
| `w`, `h` | カメラに要求する解像度 | 640, 480 |
| `fps` | 姿勢認識の最大頻度（回/秒） | 30 |
| `delegate=cpu` | 認識を CPU で実行（既定は GPU。GPU 初期化に失敗すると自動で CPU） | gpu |
| `fit=cover` | 映像範囲を画面いっぱいに拡大（左右が切れる） | contain |

デバッグ表示の見方：

- **描画 fps**：画面の更新頻度。「最長 ms」は直近の最も長い1フレーム。
- **認識 fps / 認識時間**：姿勢認識の実行頻度と1回あたりの時間。目標は認識込みで 25fps 以上。
- **左手首〜右足首**：信頼度（0〜1）。0.5 以上で発光する。
- 点の色は各関節点の信頼度（赤＝低い、緑＝高い）。細い枠はカメラ映像の範囲。

## 構成

```
src/
  main.ts                 起動、描画ループ
  config.ts               調整値（1か所に集約）と URL パラメータ
  camera.ts               フロントカメラの起動
  pose/
    poseTracker.ts        MediaPipe Pose Landmarker の呼び出し（頻度制限つき）
    smoother.ts           関節点の平滑化
    oneEuro.ts            One Euro フィルタ（単体テストあり）
    landmarks.ts          関節点の番号と型
  render/
    stageRenderer.ts      シルエットと発光の描画（Canvas 2D）
    viewport.ts           映像座標→画面座標、鏡像（単体テストあり）
  debug/debugOverlay.ts   デバッグ表示
  util/wakeLock.ts        画面スリープ防止
public/
  models/pose_landmarker_lite.task   姿勢認識モデル（同梱）
  mediapipe/wasm/                    MediaPipe の wasm（同梱）
```

- 姿勢認識：`@mediapipe/tasks-vision` 1.5.0（バージョン固定）。lite モデル、GPU、VIDEO モード、1人、セグメンテーションなし。
- モデルと wasm は同梱しているため、実行時に外部CDNへアクセスしません。
- `@mediapipe/tasks-vision` のバージョンを上げるときは、`npm run sync-assets` を実行して
  `public/mediapipe/wasm/` も一緒にコミットしてください（パッケージと wasm のバージョンは揃える必要があります）。
- 姿勢認識は同期処理で画面描画を止めるため、描画ループ（requestAnimationFrame）から毎フレーム呼びつつ、
  「新しいカメラフレームがある」かつ「頻度上限内」のときだけ実行します。

## 開発ロードマップ

1. **フェーズ1（実装済み）**：プロジェクト、自動デプロイ、カメラ、姿勢認識、シルエットと発光、デバッグ表示
2. フェーズ2：キャリブレーション画面とジェスチャー操作（両手を上げて開始・リトライ）
3. フェーズ3：生成ビート、放射ノーツ、判定、オフセット調整
4. フェーズ4：スコア、コンボ、リザルト、演出の仕上げ
5. フェーズ5：端末内の曲の読み込みと譜面の自動生成

## ライセンス表記

- MediaPipe（`@mediapipe/tasks-vision`、Pose Landmarker モデル）：Apache License 2.0、Google
