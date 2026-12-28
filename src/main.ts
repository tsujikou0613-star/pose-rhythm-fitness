import './style.css';
import { TrackPlayer } from './audio/player';
import { HitSound, isMilestone } from './audio/hitSound';
import { BeatTrackSource, FileTrackSource } from './audio/sources';
import type { Track, TrackSource } from './audio/track';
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
import { noteOrigin } from './game/body';
import { Calibrator, type Calibration } from './game/calibration';
import { DIFFICULTIES, GeneratedChartSource, type Chart, type DifficultyId } from './game/chart';
import { HandsUpDetector } from './game/gesture';
import type { ScoreSummary } from './game/score';
import { PlaySession } from './game/session';
import { makePose, poseForNotes } from './game/testPose';
import { LM } from './pose/landmarks';
import type { PoseFrame } from './pose/landmarks';
import { PoseTracker } from './pose/poseTracker';
import { StageRenderer } from './render/stageRenderer';
import { canFullscreen, enterFullscreen, exitFullscreen, isFullscreen, isStandalone } from './util/fullscreen';
import { hashString } from './util/rng';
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

// 遊び方の設定（難しさ・テンポ・判定タイミング）。端末に保存する
const optDifficulty = el<HTMLSelectElement>('optDifficulty');
const optBpm = el<HTMLSelectElement>('optBpm');
const optJump = el<HTMLSelectElement>('optJump');
const optSfx = el<HTMLSelectElement>('optSfx');
const optOffset = el<HTMLInputElement>('optOffset');
const optOffsetValue = el<HTMLOutputElement>('optOffsetValue');
const DIFFICULTY_KEY = 'prf.difficulty';
const BPM_KEY = 'prf.bpm';
const JUMP_KEY = 'prf.jump';
const SFX_KEY = 'prf.sfx';
const OFFSET_KEY = 'prf.offset';

for (const [value, d] of Object.entries(DIFFICULTIES)) optDifficulty.add(new Option(d.label, value));
for (const bpm of [90, 100, 110, 120, 130, 140, 150]) optBpm.add(new Option(`${bpm} BPM`, String(bpm)));
const savedDifficulty = readText(DIFFICULTY_KEY);
optDifficulty.value = savedDifficulty && savedDifficulty in DIFFICULTIES ? savedDifficulty : cfg.chart.difficulty;
optJump.value = (readText(JUMP_KEY) ?? (cfg.chart.jump ? 'on' : 'off')) === 'off' ? 'off' : 'on';
const savedSfx = readText(SFX_KEY);
if (savedSfx !== null && [...optSfx.options].some((o) => o.value === savedSfx)) optSfx.value = savedSfx;
else optSfx.value = String(cfg.hitSoundVolume);
const savedBpm = Number(readText(BPM_KEY));
optBpm.value = String([...optBpm.options].some((o) => Number(o.value) === savedBpm) ? savedBpm : cfg.bpm);
const savedOffset = Number(readText(OFFSET_KEY) ?? NaN);
optOffset.value = String(Number.isFinite(savedOffset) ? savedOffset : cfg.judgeOffsetMs);
const showOffset = () => {
  const v = Number(optOffset.value);
  optOffsetValue.textContent = `${v > 0 ? '+' : ''}${v} ms`;
};
optOffset.addEventListener('input', showOffset);
showOffset();

// 曲：内蔵ビートか、端末の曲ファイル。ファイルは端末の中だけで読み込む
const optSong = el<HTMLSelectElement>('optSong');
const optFile = el<HTMLInputElement>('optFile');
const showSongRows = () => {
  const useFile = optSong.value === 'file';
  el('optFileRow').hidden = !useFile;
  el('optBpmRow').hidden = useFile;
};
optSong.addEventListener('change', showSongRows);
showSongRows();

/** 設定欄で選ばれている音源と、それを見分けるキー */
function selectedSource(): { key: string; source: TrackSource } {
  const file = optSong.value === 'file' ? optFile.files?.[0] : undefined;
  if (file) return { key: `file/${file.name}/${file.size}/${file.lastModified}`, source: new FileTrackSource(file) };
  return { key: `beat/${cfg.bpm}`, source: new BeatTrackSource(cfg.bpm) };
}

/** 設定欄の値を cfg に反映して保存する */
function applyPlaySettings(): void {
  cfg.chart.difficulty = optDifficulty.value as DifficultyId;
  cfg.bpm = Number(optBpm.value);
  cfg.chart.jump = optJump.value !== 'off';
  cfg.judgeOffsetMs = Number(optOffset.value);
  cfg.hitSoundVolume = Number(optSfx.value);
  writeText(SFX_KEY, optSfx.value);
  writeText(DIFFICULTY_KEY, cfg.chart.difficulty);
  writeText(BPM_KEY, String(cfg.bpm));
  writeText(JUMP_KEY, cfg.chart.jump ? 'on' : 'off');
  writeText(OFFSET_KEY, String(cfg.judgeOffsetMs));
}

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

// 音の再生。最初のタップの中で作る（ブラウザの決まりで、操作なしには音を出せない）
let player: TrackPlayer | null = null;
function resumeAudio(): void {
  const ctx = player?.ctx;
  if (ctx && ctx.state !== 'running') void ctx.resume().catch(() => {});
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') resumeAudio();
});

// 画面をタップすると、止まっていた音を再開し、全画面を切り替える
// （カメラの許可表示などで全画面が解除された場合の復帰用）
canvas.addEventListener('click', () => {
  resumeAudio();
  if (!canFullscreen() || isStandalone()) return;
  if (isFullscreen()) exitFullscreen();
  else enterFullscreen();
});

function setStatus(text: string): void {
  if (statusEl.textContent !== text) statusEl.textContent = text;
  statusEl.hidden = text === '';
}

// カメラと音の再生には、最初に1回のタップが必要
let started = false;
/** 設定を開き直したときの「決定」の処理。run() が設定する */
let onSettingsDone: (() => void) | null = null;
startButton.addEventListener('click', () => {
  if (started) onSettingsDone?.();
  else void start();
});

async function start(): Promise<void> {
  // 全画面化はタップの処理の中で（待ち時間をはさまずに）要求する必要がある
  enterFullscreen();
  if (!player) {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    player = new TrackPlayer(new Ctx());
  }
  resumeAudio();
  applyPlaySettings();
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
    started = true;
    run(null, player);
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
    started = true;
    run(tracker, player);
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

function run(initialTracker: PoseTracker | null, player: TrackPlayer): void {
  // 自動計測で作り直すことがあるので差し替え可能にしておく。切り替え中は null
  let tracker: PoseTracker | null = initialTracker;
  let camera = cfg.camera;
  const hitSound = new HitSound(player.ctx, cfg.hitSoundVolume);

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

  // ---- 曲と譜面 ----
  // 「音源」（TrackSource）が音と拍の情報を用意し、「譜面の供給元」（ChartSource）が拍の情報から譜面を作る。
  let track: Track | null = null;
  let chart: Chart | null = null;
  let trackMessage = '曲を準備中…';
  let loadId = 0;

  const makeChart = () => {
    if (!track) return;
    chart = new GeneratedChartSource({
      difficulty: DIFFICULTIES[cfg.chart.difficulty],
      safety: cfg.chart.safety,
      seed: hashString(`${track.title}/${cfg.chart.difficulty}`),
      jump: cfg.chart.jump,
      leadInSec: cfg.chart.leadInSec,
      tailSec: cfg.chart.tailSec,
    }).create(track.analysis);
  };

  const loadTrack = async (source: TrackSource) => {
    const id = ++loadId;
    track = null;
    chart = null;
    trackMessage = '曲を準備中…';
    try {
      const t = await source.load(player.ctx, (m) => {
        if (id === loadId) trackMessage = m;
      });
      if (id !== loadId) return;
      track = t;
      makeChart();
    } catch (err) {
      console.error(err);
      if (id !== loadId) return;
      trackMessage = `${err instanceof Error ? err.message : '曲を読み込めませんでした'}\n右上の⚙で選び直してください`;
    }
  };
  const first = selectedSource();
  let loadedKey = first.key;
  void loadTrack(first.source);

  // ---- 画面の部品 ----
  const hud = el('hud');
  const hudScore = el('hudScore');
  const hudCombo = el('hudCombo');
  const hudProgress = el('hudProgress');
  const resultEl = el('result');
  const corner = el<HTMLButtonElement>('cornerButton');
  let shownScore = -1;
  let shownCombo = -1;
  /** コンボの区切りの演出（出ていなければ null） */
  let comboBurst: { combo: number; at: number } | null = null;

  const showResult = (r: ScoreSummary) => {
    el('resultRank').textContent = r.rank;
    el('resultScore').textContent = r.score.toLocaleString();
    el('resultRate').textContent = `${Math.round(r.hitRate * 100)}%`;
    el('resultCombo').textContent = String(r.maxCombo);
    el('resultCounts').textContent = `${r.perfect} / ${r.good} / ${r.miss}`;
    // ヒットしたタイミングが一方に偏っていたら、判定タイミングの補正を案内する
    const hint = el('resultHint');
    const ms = Math.round((r.meanErrorSec * 1000) / 10) * 10;
    const hits = r.perfect + r.good;
    hint.hidden = !(hits >= 10 && Math.abs(ms) >= 60);
    if (!hint.hidden) {
      const next = Math.max(-200, Math.min(400, cfg.judgeOffsetMs + ms));
      hint.textContent = `タイミングが平均 ${Math.abs(ms)}ms ${ms > 0 ? '遅め' : '早め'}でした。設定（右上の⚙）の「判定タイミング」を ${next > 0 ? '+' : ''}${next} にすると合いやすくなります。`;
    }
    resultEl.hidden = false;
  };

  // 画面の流れ：キャリブレーション → 待機（両手を上げて開始）→ プレイ → リザルト（両手を上げてもう一度）
  type Scene =
    | { name: 'calibrating' }
    | { name: 'standby'; calib: Calibration; lostSince: number }
    | { name: 'playing'; calib: Calibration; session: PlaySession; track: Track; chart: Chart; beatIndex: number; lostSince: number }
    | { name: 'result'; calib: Calibration; since: number };
  let scene: Scene = { name: 'calibrating' };
  const calibrator = new Calibrator(cfg);
  const handsUp = new HandsUpDetector(cfg);
  /** 両手を上げてから曲が始まるまでの秒数（カウントダウン） */
  const PRE_ROLL_SEC = 3;
  let settingsOpen = false;

  const startPlay = (calib: Calibration) => {
    if (!track || !chart) return;
    resultEl.hidden = true;
    player.start(track.buffer, PRE_ROLL_SEC);
    scene = {
      name: 'playing',
      calib,
      session: new PlaySession(chart, calib.targets, calib.aspect, cfg, noteOrigin(calib.body)),
      track,
      chart,
      beatIndex: 0,
      lostSince: -1,
    };
    shownScore = shownCombo = -1;
    comboBurst = null;
  };

  const endPlay = (sc: Extract<Scene, { name: 'playing' }>, now: number) => {
    player.fadeOut(1.2);
    showResult(sc.session.summary());
    scene = { name: 'result', calib: sc.calib, since: now };
    handsUp.reset();
  };

  /** 両手を上げるジェスチャーを調べ、進み具合を手首のまわりに描く。成立したら true */
  const checkHandsUp = (pose: PoseFrame, calib: Calibration, now: number): boolean => {
    const g = handsUp.update(pose.joints, now);
    if (g.progress > 0) {
      const r = calib.body.shoulderWidth * 0.5;
      for (const i of [LM.LEFT_WRIST, LM.RIGHT_WRIST]) {
        const w = pose.joints[i]!;
        renderer.drawProgress(w.x, w.y, r, g.progress, '#ffffff');
      }
    }
    return g.triggered;
  };

  // 右上のボタン：プレイ中は中断、それ以外は設定を開く
  corner.addEventListener('click', () => {
    resumeAudio();
    if (scene.name === 'playing') {
      endPlay(scene, performance.now());
      return;
    }
    settingsOpen = true;
    startOverlay.classList.add('settings-mode');
    startButton.disabled = false;
    startButton.textContent = '決定';
    startOverlay.hidden = false;
  });
  onSettingsDone = () => {
    resumeAudio();
    applyPlaySettings();
    const next = selectedSource();
    if (next.key !== loadedKey) {
      loadedKey = next.key;
      void loadTrack(next.source);
    } else {
      makeChart();
    }
    startOverlay.hidden = true;
    settingsOpen = false;
    handsUp.reset();
  };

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
        if (!track || !chart) return trackMessage;
        if (player.ctx.state !== 'running') return '画面を1回タップしてください\n（音を出せるようにします）';
        if (checkHandsUp(pose, scene.calib, now)) startPlay(scene.calib);
        const title = track.title.length > 22 ? `${track.title.slice(0, 21)}…` : track.title;
        return `両手を上げてスタート\n${title}\n${Math.round(track.analysis.bpm)} BPM・${DIFFICULTIES[cfg.chart.difficulty].label}`;
      }
      case 'playing': {
        const { session, calib } = scene;
        const songNow = player.songTime(now);
        const origin = noteOrigin(calib.body);

        // 判定は、予測していない姿勢と、その撮影時刻で行う。
        // 画面に出るのが遅れても、体が実際にその位置にあった時刻で判定できる
        const raw = cfg.fakePose ? pose : (tracker?.getPose(now, false) ?? null);
        if (raw) session.feedPose(raw, player.songTimeAt(raw.timeMs) - cfg.judgeOffsetMs / 1000);
        session.update(songNow);
        hitSound.setVolume(cfg.hitSoundVolume);
        for (const hit of session.takeHits()) {
          hitSound.play(hit);
          if (hit.grade !== 'miss' && isMilestone(hit.combo)) comboBurst = { combo: hit.combo, at: songNow };
        }

        renderer.drawTargets(calib.targets, 0.3);
        const beats = scene.track.analysis.beats;
        while (scene.beatIndex + 1 < beats.length && beats[scene.beatIndex + 1]!.time <= songNow) scene.beatIndex++;
        const beat = beats[scene.beatIndex];
        const nextBeat = beats[scene.beatIndex + 1];
        if (beat && nextBeat && songNow >= beat.time) {
          renderer.drawBeatPulse(origin, (songNow - beat.time) / (nextBeat.time - beat.time), beat.indexInBar === 0);
        }
        renderer.drawSlides(calib.targets, origin, session.visibleSlides(songNow));
        const visible = session.visibleNotes(songNow);
        renderer.drawNotes(calib.targets, origin, visible);
        renderer.drawJumpNotes(calib.targets, origin, visible);
        renderer.drawEffects(
          calib.targets,
          session.effects.map((e) => ({ target: e.target, grade: e.grade, age: songNow - e.at, id: e.id })),
        );
        if (comboBurst) renderer.drawComboBurst(origin, comboBurst.combo, songNow - comboBurst.at);
        if (songNow < 0) renderer.drawCenterText(String(Math.ceil(-songNow)), 0.9);

        if (session.score.score !== shownScore) {
          shownScore = session.score.score;
          hudScore.textContent = shownScore.toLocaleString();
        }
        if (session.score.combo !== shownCombo) {
          shownCombo = session.score.combo;
          hudCombo.innerHTML = shownCombo >= 3 ? `${shownCombo}<small>COMBO</small>` : '';
          // 数字が増えるたびに弾ませる（アニメーションを最初からやり直す）
          hudCombo.classList.remove('pop');
          void hudCombo.offsetWidth;
          if (shownCombo >= 3) hudCombo.classList.add('pop');
        }
        const lastNote = scene.chart.notes.at(-1)?.time ?? 0;
        const endAt = Math.min(scene.track.analysis.duration, lastNote + 2.5);
        hudProgress.style.width = `${Math.max(0, Math.min(1, songNow / endAt)) * 100}%`;

        if (songNow >= endAt) {
          endPlay(scene, now);
          return '';
        }
        // 全身が外れたら知らせる（プレイは止めない）
        const ankle = (i: number) => (pose?.joints[i]?.v ?? 0) >= cfg.render.limbVisibility;
        const inFrame = pose !== null && (ankle(LM.LEFT_ANKLE) || ankle(LM.RIGHT_ANKLE));
        if (inFrame) scene.lostSince = -1;
        else if (scene.lostSince < 0) scene.lostSince = now;
        return !inFrame && now - scene.lostSince > 1200 ? '全身が映る位置に戻ってください' : '';
      }
      case 'result': {
        renderer.drawTargets(scene.calib.targets, 0.25);
        // 終わった直後の姿勢で誤って始まらないよう、少し待ってから受け付ける
        if (pose && now - scene.since > 1500 && track && chart && checkHandsUp(pose, scene.calib, now)) {
          startPlay(scene.calib);
        }
        return '';
      }
    }
  };

  /** 合成した姿勢。待機中は 9秒周期で両手を上げ、プレイ中は譜面どおりに動く（7つに1つは取り逃す） */
  const fakeFrame = (now: number): PoseFrame => {
    if (scene.name === 'playing') {
      const t = player.songTimeAt(now) - cfg.judgeOffsetMs / 1000;
      return { joints: poseForNotes(scene.chart.notes, scene.calib.targets, t, 0.12, (i) => i % 7 === 6, noteOrigin(scene.calib.body)), timeMs: now };
    }
    return fakePose(now);
  };

  const frame = (now: number) => {
    // 認識は Worker で動く。ここでは「次の認識を始めるか」を決めるだけ
    tracker?.update(video, now);
    player.sync(now);
    const pose = cfg.fakePose ? fakeFrame(now) : (tracker?.getPose(now) ?? null);

    renderer.draw(pose, video.videoWidth || 480, video.videoHeight || 640);
    bench?.tick(now, tracker, pose, video);
    // 性能の計測中はゲームの流れを止め、計測の案内だけを出す
    setStatus(bench ? bench.message : settingsOpen ? '' : updateScene(now, pose));
    hud.hidden = scene.name !== 'playing';
    corner.hidden = bench !== null || settingsOpen;
    const cornerLabel = scene.name === 'playing' ? '■' : '⚙';
    if (corner.textContent !== cornerLabel) corner.textContent = cornerLabel;
    debug?.update(now, tracker?.stats ?? null, pose, video, renderer.width, renderer.height, TRACKING_PRESETS[cfg.tracking].label);

    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}
