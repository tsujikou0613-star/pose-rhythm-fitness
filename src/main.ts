import './style.css';
import { countCameraFrames, startCamera } from './camera';
import { loadConfig } from './config';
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
    const [, tracker] = await Promise.all([startCamera(video, cfg), PoseTracker.create(cfg)]);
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

function run(tracker: PoseTracker): void {
  const debug = cfg.debug ? new DebugOverlay(el('debug'), countCameraFrames(video)) : null;

  const frame = (now: number) => {
    // 認識は「新しいカメラフレームがあり、かつ頻度上限内」のときだけ実行される
    tracker.update(video, now);
    const pose = tracker.getPose(now);

    renderer.draw(pose, video.videoWidth, video.videoHeight);
    setStatus(pose ? '' : '体が映っていません');
    debug?.update(now, tracker.stats, pose, video, renderer.width, renderer.height);

    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}
