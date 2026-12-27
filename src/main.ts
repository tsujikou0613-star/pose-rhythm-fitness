import './style.css';
import { countCameraFrames, startCamera, stopCamera } from './camera';
import { loadConfig, type AppConfig } from './config';
import { BENCH_CASES, Benchmark, getGpuName, type BenchCase } from './debug/benchmark';
import { DebugOverlay } from './debug/debugOverlay';
import { PoseTracker } from './pose/poseTracker';
import { StageRenderer } from './render/stageRenderer';
import { keepScreenAwake } from './util/wakeLock';

function el<T extends HTMLElement>(id: string): T {
  const e = document.getElementById(id);
  if (!e) throw new Error(`#${id} が見つかりません`);
  return e as T;
}

const cfg = loadConfig(location.search);
const canvas = el<HTMLCanvasElement>('stage');
const video = el<HTMLVideoElement>('camera');
const statusEl = el<HTMLDivElement>('status');
const startOverlay = el<HTMLDivElement>('start');
const startButton = el<HTMLButtonElement>('startButton');
const startError = el<HTMLParagraphElement>('startError');

el('buildId').textContent = `build ${__BUILD_ID__}`;

const renderer = new StageRenderer(canvas, cfg);

function setStatus(text: string): void {
  if (statusEl.textContent !== text) statusEl.textContent = text;
  statusEl.hidden = text === '';
}

// カメラと（将来の）音の再生には、最初に1回のタップが必要
startButton.addEventListener('click', () => {
  void start();
});

async function start(): Promise<void> {
  startButton.disabled = true;
  startButton.textContent = '準備中…';
  startError.hidden = true;
  try {
    // カメラの許可待ちとモデルの読み込みを並行して進める
    const [, tracker] = await Promise.all([
      startCamera(video, cfg.camera),
      PoseTracker.create(cfg),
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

function run(initialTracker: PoseTracker): void {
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
    tracker = await PoseTracker.create(next);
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

  const frame = (now: number) => {
    // 認識は Worker で動く。ここでは「次の認識を始めるか」を決めるだけ
    tracker?.update(video, now);
    const pose = tracker?.getPose(now) ?? null;

    renderer.draw(pose, video.videoWidth, video.videoHeight);
    bench?.tick(now, tracker, pose, video);
    setStatus(bench ? bench.message : pose ? '' : '体が映っていません');
    debug?.update(now, tracker?.stats ?? null, pose, video, renderer.width, renderer.height);

    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}
