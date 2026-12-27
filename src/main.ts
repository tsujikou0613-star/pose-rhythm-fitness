import './style.css';
import { countCameraFrames, startCamera, stopCamera } from './camera';
import {
  TRACKING_PRESETS,
  applyTrackingPreset,
  isTrackingPreset,
  loadConfig,
  type AppConfig,
  type TrackingPreset,
} from './config';
import { BENCH_CASES, Benchmark, getGpuName, type BenchCase } from './debug/benchmark';
import { DebugOverlay } from './debug/debugOverlay';
import { Calibrator, type Calibration } from './game/calibration';
import { HandsUpDetector } from './game/gesture';
import { makePose } from './game/testPose';
import { LM } from './pose/landmarks';
import type { PoseFrame } from './pose/landmarks';
import { PoseTracker } from './pose/poseTracker';
import { StageRenderer } from './render/stageRenderer';
import { canFullscreen, enterFullscreen, exitFullscreen, isFullscreen, isStandalone } from './util/fullscreen';
import { keepScreenAwake } from './util/wakeLock';

function el<T extends HTMLElement>(id: string): T {
  const e = document.getElementById(id);
  if (!e) throw new Error(`#${id} が見つかりません`);
  return e as T;
}

// 保存できない環境（プライベートブラウズなど）でも動くようにする
function readFlag(key: string): boolean {
  try {
    return localStorage.getItem(key) === '1';
  } catch {
    return false;
  }
}
function writeFlag(key: string, value: boolean): void {
  writeText(key, value ? '1' : '0');
}
function readText(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function writeText(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // 保存できなくても遊べる
  }
}

const cfg = loadConfig(location.search);
const canvas = el<HTMLCanvasElement>('stage');
const video = el<HTMLVideoElement>('camera');
const statusEl = el<HTMLDivElement>('status');
const startOverlay = el<HTMLDivElement>('start');
const startButton = el<HTMLButtonElement>('startButton');
const startError = el<HTMLParagraphElement>('startError');

el('buildId').textContent = `build ${__BUILD_ID__}`;

const optDebug = el<HTMLInputElement>('optDebug');
const optBench = el<HTMLInputElement>('optBench');
const optTracking = el<HTMLSelectElement>('optTracking');
const DEBUG_KEY = 'prf.debug';
const TRACKING_KEY = 'prf.tracking';

// 追従の速さ（動きの予測と平滑化の強さ）。端末に保存する
for (const [value, preset] of Object.entries(TRACKING_PRESETS)) {
  optTracking.add(new Option(preset.label, value));
}
const savedTracking = readText(TRACKING_KEY);
optTracking.value = isTrackingPreset(savedTracking) ? savedTracking : cfg.tracking;

// デバッグ表示は開始画面のチェックで切り替える（端末に保存）。URL の ?debug=1 でも有効になる。
// ホーム画面から起動すると URL パラメータを付けられないため、画面上で選べるようにしている。
optDebug.checked = cfg.debug || readFlag(DEBUG_KEY);
optBench.checked = cfg.benchmark;
optBench.addEventListener('change', () => {
  if (optBench.checked) optDebug.checked = true;
});
optDebug.addEventListener('change', () => {
  if (!optDebug.checked) optBench.checked = false;
});

// ブラウザのタブ内で開いているときだけ、ホーム画面への追加を案内する
el('installHint').hidden = isStandalone();

const renderer = new StageRenderer(canvas, cfg);

// プレイ中に画面をタップすると全画面を切り替えられる（カメラの許可表示などで解除された場合の復帰用）
canvas.addEventListener('click', () => {
  if (!canFullscreen() || isStandalone()) return;
  if (isFullscreen()) exitFullscreen();
  else enterFullscreen();
});

function setStatus(text: string): void {
  if (statusEl.textContent !== text) statusEl.textContent = text;
  statusEl.hidden = text === '';
}

// カメラと（将来の）音の再生には、最初に1回のタップが必要
startButton.addEventListener('click', () => {
  void start();
});

async function start(): Promise<void> {
  // 全画面化はタップの処理の中で（待ち時間をはさまずに）要求する必要がある
  enterFullscreen();
  cfg.debug = optDebug.checked;
  cfg.benchmark = optBench.checked;
  writeFlag(DEBUG_KEY, cfg.debug);
  applyTrackingPreset(cfg, optTracking.value as TrackingPreset);
  writeText(TRACKING_KEY, cfg.tracking);

  startButton.disabled = true;
  startButton.textContent = '準備中…';
  startError.hidden = true;
  if (cfg.fakePose) {
    startOverlay.hidden = true;
    run(null);
    return;
  }
  try {
    // カメラの許可待ちとモデルの読み込みを並行して進める
    const [, tracker] = await Promise.all([
      startCamera(video, cfg.camera),
      PoseTracker.create(cfg, video),
    ]);
    startOverlay.hidden = true;
    keepScreenAwake();
    run(tracker);
  } catch (err) {
    console.error(err);
    startError.textContent = err instanceof Error ? err.message : String(err);
    startError.hidden = false;
    startButton.disabled = false;
    startButton.textContent = 'もう一度試す';
  }
}

/** 合成した姿勢（9秒周期：立つ → 両手を上げる → 下ろす）。カメラなしでの動作確認用 */
function fakePose(now: number): PoseFrame {
  const t = now % 9000;
  return { joints: makePose({ handsUp: t > 4500 && t < 6000 }), timeMs: now };
}

function run(initialTracker: PoseTracker | null): void {
  // 自動計測で作り直すことがあるので差し替え可能にしておく。切り替え中は null
  let tracker: PoseTracker | null = initialTracker;
  let camera = cfg.camera;

  const cameraFrames = countCameraFrames(video);
  const debug = cfg.debug ? new DebugOverlay(el('debug'), cameraFrames) : null;

  /** カメラと認識を指定の設定で作り直す */
  const reconfigure = async (c: Pick<BenchCase, 'delegate' | 'useWorker' | 'width' | 'height'>) => {
    tracker?.dispose();
    tracker = null;
    if (c.width !== camera.width || c.height !== camera.height) {
      camera = { ...camera, width: c.width, height: c.height };
      stopCamera(video);
      await startCamera(video, camera);
    }
    const next: AppConfig = { ...cfg, pose: { ...cfg.pose, delegate: c.delegate, useWorker: c.useWorker } };
    tracker = await PoseTracker.create(next, video);
    debug?.resetHistory();
  };

  let bench: Benchmark | null = null;
  if (debug && cfg.benchmark) {
    bench = new Benchmark(
      BENCH_CASES,
      reconfigure,
      () => reconfigure({ ...cfg.pose, ...cfg.camera }),
      cameraFrames,
      cfg.benchmarkNow,
    );
    debug.benchResults = bench.results;
    debug.benchNote = `GPU ${getGpuName().slice(0, 40)}`;
  }

  // 画面の流れ：キャリブレーション → 待機（両手を上げて開始）→ 開始
  type Scene =
    | { name: 'calibrating' }
    | { name: 'standby'; calib: Calibration; lostSince: number }
    | { name: 'started'; calib: Calibration; since: number };
  let scene: Scene = { name: 'calibrating' };
  const calibrator = new Calibrator(cfg);
  const handsUp = new HandsUpDetector(cfg);
  const STARTED_MS = 3000;

  /** 画面ごとの処理と描画。画面に大きく出す案内を返す */
  const updateScene = (now: number, pose: PoseFrame | null): string => {
    const aspect = video.videoHeight > 0 ? video.videoWidth / video.videoHeight : 0.75;
    switch (scene.name) {
      case 'calibrating': {
        const s = calibrator.update(pose, aspect, now);
        renderer.drawProgress(0.5, 0.5, 0.36, s.progress, cfg.render.handGlowColor);
        if (s.result) {
          scene = { name: 'standby', calib: s.result, lostSince: -1 };
          handsUp.reset();
        }
        return s.message;
      }
      case 'standby': {
        renderer.drawTargets(scene.calib.targets, 0.7);
        if (!pose) {
          // しばらく見失ったら、立ち位置が変わったとみなして測り直す
          if (scene.lostSince < 0) scene.lostSince = now;
          if (now - scene.lostSince > cfg.calibration.lostResetMs) {
            calibrator.reset();
            scene = { name: 'calibrating' };
          }
          return '体が映っていません';
        }
        scene.lostSince = -1;
        const g = handsUp.update(pose.joints, now);
        if (g.progress > 0) {
          const r = scene.calib.body.shoulderWidth * 0.5;
          for (const i of [LM.LEFT_WRIST, LM.RIGHT_WRIST]) {
            const w = pose.joints[i]!;
            renderer.drawProgress(w.x, w.y, r, g.progress, '#ffffff');
          }
        }
        if (g.triggered) scene = { name: 'started', calib: scene.calib, since: now };
        return '両手を上げてスタート';
      }
      case 'started': {
        renderer.drawTargets(scene.calib.targets, 1);
        if (now - scene.since > STARTED_MS) {
          scene = { name: 'standby', calib: scene.calib, lostSince: -1 };
          handsUp.reset();
        }
        return 'スタート！';
      }
    }
  };

  const frame = (now: number) => {
    // 認識は Worker で動く。ここでは「次の認識を始めるか」を決めるだけ
    tracker?.update(video, now);
    const pose = cfg.fakePose ? fakePose(now) : (tracker?.getPose(now) ?? null);

    renderer.draw(pose, video.videoWidth || 480, video.videoHeight || 640);
    bench?.tick(now, tracker, pose, video);
    // 性能の計測中はゲームの流れを止め、計測の案内だけを出す
    setStatus(bench ? bench.message : updateScene(now, pose));
    debug?.update(now, tracker?.stats ?? null, pose, video, renderer.width, renderer.height, TRACKING_PRESETS[cfg.tracking].label);

    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}
