import './style.css';
import { TrackPlayer } from './audio/player';
import { HitSound, isMilestone } from './audio/hitSound';
import { SongLibrary, type SongInfo } from './audio/songLibrary';
import { BeatTrackSource, StoredTrackSource } from './audio/sources';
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
import { layoutMenu, noteOrigin, type MenuSpot } from './game/body';
import { Calibrator, type Calibration } from './game/calibration';
import { DIFFICULTIES, GeneratedChartSource, type Chart, type DifficultyId } from './game/chart';
import { DwellButtons } from './game/dwell';
import { HandsUpDetector } from './game/gesture';
import { MovementMeter, estimateBodyHeight } from './game/movement';
import {
  addPlay,
  bestKey,
  dayKey,
  formatDistance,
  formatDuration,
  parseBook,
  streakDays,
  totals,
  type Best,
} from './game/records';
import type { ScoreSummary } from './game/score';
import { PlaySession } from './game/session';
import { makePose, poseForNotes } from './game/testPose';
import { LM, TRACKED_POINTS } from './pose/landmarks';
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
const optSfx = el<HTMLSelectElement>('optSfx');
const optNight = el<HTMLSelectElement>('optNight');
const optOffset = el<HTMLInputElement>('optOffset');
const optOffsetValue = el<HTMLOutputElement>('optOffsetValue');
const DIFFICULTY_KEY = 'prf.difficulty';
const BPM_KEY = 'prf.bpm';
const SFX_KEY = 'prf.sfx';
// 深夜モード：足音の出る動き（ジャンプ・連続ジャンプ・もも上げ）を出さない
const NIGHT_KEY = 'prf.night';
const OFFSET_KEY = 'prf.offset';

for (const [value, d] of Object.entries(DIFFICULTIES)) optDifficulty.add(new Option(d.label, value));
for (const bpm of [90, 100, 110, 120, 130, 140, 150]) optBpm.add(new Option(`${bpm} BPM`, String(bpm)));
const savedDifficulty = readText(DIFFICULTY_KEY);
optDifficulty.value = savedDifficulty && savedDifficulty in DIFFICULTIES ? savedDifficulty : cfg.chart.difficulty;
optNight.value = readText(NIGHT_KEY) === 'on' || !cfg.chart.jump ? 'on' : 'off';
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

// ---- 記録（ベスト・履歴・運動量）。端末の中だけに保存する ----
const RECORDS_KEY = 'prf.records';
let book = parseBook(readText(RECORDS_KEY));

/** 開始画面の記録欄を、いまの記録で描き直す */
function renderRecords(): void {
  const all = totals(book);
  el('records').hidden = all.plays === 0;
  if (all.plays === 0) return;
  const today = book.days[dayKey(Date.now())];
  el('recStreak').textContent = `${streakDays(book, Date.now())}日`;
  el('recToday').textContent = today ? `${formatDuration(today.sec)}・${formatDistance(today.moveM)}` : 'まだ';
  el('recTotal').textContent = `${all.plays}回・${formatDistance(all.moveM)}`;
  const rows = book.plays
    .slice(-12)
    .reverse()
    .map((p) => {
      const d = new Date(p.at);
      const when = `${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
      const label = DIFFICULTIES[p.difficulty as DifficultyId]?.label ?? p.difficulty;
      const tr = document.createElement('tr');
      for (const text of [when, `${p.title}（${label}）`, `${p.score.toLocaleString()} ${p.completed ? p.rank : '中断'}`]) {
        const td = document.createElement('td');
        td.textContent = text;
        tr.append(td);
      }
      return tr;
    });
  el('recHistory').replaceChildren(...rows);
}
renderRecords();

// ---- 曲：内蔵ビートか、端末に保存した曲（曲ライブラリ）。曲は端末の中だけで扱う ----
const optSong = el<HTMLSelectElement>('optSong');
const optFile = el<HTMLInputElement>('optFile');
const optSongDelete = el<HTMLButtonElement>('optSongDelete');
const SONG_KEY = 'prf.song';
const library = new SongLibrary();
let songs: SongInfo[] = [];
const songValue = (s: SongInfo) => `song:${s.id}`;
const selectedSong = () => songs.find((s) => songValue(s) === optSong.value);
/** 設定欄で選ばれている曲を見分けるキー（記録にも使う） */
const selectedSongKey = () => {
  const song = selectedSong();
  return song ? `song/${song.id}` : `beat/${Number(optBpm.value)}`;
};

const showSongRows = () => {
  el('optFileRow').hidden = optSong.value !== 'add';
  el('optBpmRow').hidden = optSong.value !== 'beat';
  optSongDelete.hidden = !selectedSong();
  const best = book.best[bestKey(selectedSongKey(), optDifficulty.value, optNight.value !== 'on')];
  el('optSongBest').textContent = best ? `ベスト ${best.score.toLocaleString()}（${best.rank}）` : '';
};
for (const o of [optSong, optDifficulty, optNight, optBpm]) o.addEventListener('change', showSongRows);

/** 曲の選択肢を作り直し、select の曲を選ぶ（なければ内蔵ビート） */
function rebuildSongOptions(select: string): void {
  optSong.replaceChildren(
    new Option('内蔵ビート', 'beat'),
    ...songs.map((s) => new Option(`♪ ${s.title}`, songValue(s))),
    new Option('＋ 曲を追加…', 'add'),
  );
  optSong.value = [...optSong.options].some((o) => o.value === select) ? select : 'beat';
  showSongRows();
}
rebuildSongOptions('beat');
const libraryReady = library.list().then((list) => {
  songs = list;
  rebuildSongOptions(readText(SONG_KEY) ?? 'beat');
});

optFile.addEventListener('change', () => {
  const files = [...(optFile.files ?? [])];
  if (files.length === 0) return;
  void (async () => {
    try {
      let last: SongInfo | null = null;
      for (const f of files) last = await library.add(f);
      songs = await library.list();
      optFile.value = '';
      rebuildSongOptions(last ? songValue(last) : 'beat');
      if (!library.persistent) {
        el('optFileNote').textContent =
          'この端末では曲を保存できないため、アプリを閉じると曲は消えます。外部には送信しません。';
      }
    } catch (err) {
      console.error(err);
      startError.textContent = '曲を追加できませんでした';
      startError.hidden = false;
    }
  })();
});

optSongDelete.addEventListener('click', () => {
  const song = selectedSong();
  if (!song || !confirm(`「${song.title}」を端末から削除しますか？\n（スコアの記録は残ります）`)) return;
  void (async () => {
    await library.remove(song.id).catch((err) => console.error(err));
    songs = await library.list();
    rebuildSongOptions('beat');
  })();
});

/** 設定欄で選ばれている音源と、それを見分けるキー */
function selectedSource(): { key: string; source: TrackSource } {
  const song = selectedSong();
  if (song) {
    const source = new StoredTrackSource(song.title, () => library.data(song.id), song.analysis, (analysis) => {
      song.analysis = analysis;
      void library.saveAnalysis(song.id, analysis);
    });
    return { key: selectedSongKey(), source };
  }
  return { key: `beat/${cfg.bpm}`, source: new BeatTrackSource(cfg.bpm) };
}

/** 設定欄の値を cfg に反映して保存する */
function applyPlaySettings(): void {
  // 「曲を追加」を選んだまま閉じたら、内蔵ビートに戻す
  if (optSong.value === 'add') rebuildSongOptions('beat');
  writeText(SONG_KEY, optSong.value);
  cfg.chart.difficulty = optDifficulty.value as DifficultyId;
  cfg.bpm = Number(optBpm.value);
  cfg.judgeOffsetMs = Number(optOffset.value);
  cfg.chart.jump = optNight.value !== 'on';
  writeText(NIGHT_KEY, optNight.value);
  cfg.hitSoundVolume = Number(optSfx.value);
  writeText(SFX_KEY, optSfx.value);
  writeText(DIFFICULTY_KEY, cfg.chart.difficulty);
  writeText(BPM_KEY, String(cfg.bpm));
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
  await libraryReady.catch(() => {});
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
  const hudFeverBar = el('hudFeverBar');
  const resultEl = el('result');
  const corner = el<HTMLButtonElement>('cornerButton');
  let shownScore = -1;
  let shownCombo = -1;
  let shownFever = -1;
  /** コンボの区切りやフィーバー開始の演出（出ていなければ null） */
  let burst: { text: string; at: number } | null = null;

  const showResult = (r: ScoreSummary, extra: { moveM: number; isBest: boolean; previous: Best | null }) => {
    el('resultNew').hidden = !extra.isBest;
    el('resultBest').textContent = extra.previous
      ? `${extra.previous.score.toLocaleString()}（${extra.previous.rank}）`
      : extra.isBest
        ? 'はじめての記録'
        : '—';
    el('resultMove').textContent = formatDistance(extra.moveM);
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
    | {
        name: 'playing';
        calib: Calibration;
        session: PlaySession;
        track: Track;
        chart: Chart;
        /** 曲を見分けるキー（記録用） */
        songKey: string;
        meter: MovementMeter;
        beatIndex: number;
        lostSince: number;
      }
    | { name: 'result'; calib: Calibration; since: number };
  let scene: Scene = { name: 'calibrating' };
  const calibrator = new Calibrator(cfg);
  const handsUp = new HandsUpDetector(cfg);
  const dwell = new DwellButtons({ ...cfg.menu, minVisibility: cfg.calibration.minVisibility });
  /** 両手を上げてから曲が始まるまでの秒数（カウントダウン） */
  const PRE_ROLL_SEC = 3;
  let settingsOpen = false;
  /** リザルト中に体を見失った時刻（見えていれば -1） */
  let resultLostSince = -1;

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
      songKey: loadedKey,
      meter: new MovementMeter(
        estimateBodyHeight((calib.body.leftShoulder.y + calib.body.rightShoulder.y) / 2, calib.body.ankleY),
        calib.aspect,
        cfg.judge.minVisibility,
      ),
      beatIndex: 0,
      lostSince: -1,
    };
    shownScore = shownCombo = shownFever = -1;
    burst = null;
  };

  /** プレイを終えて記録し、リザルトを出す。completed は曲の最後までプレイしたか */
  const endPlay = (sc: Extract<Scene, { name: 'playing' }>, now: number, completed: boolean) => {
    const playSec = Math.max(0, Math.min(player.songTime(now), sc.track.analysis.duration));
    player.fadeOut(1.2);
    const summary = sc.session.summary();
    const moveM = sc.meter.total * cfg.bodyHeightM;
    let previous = book.best[bestKey(sc.songKey, cfg.chart.difficulty, cfg.chart.jump)] ?? null;
    let isBest = false;
    // すぐやめた回は記録しない
    if (playSec >= 10) {
      const r = addPlay(book, {
        at: Date.now(),
        songKey: sc.songKey,
        title: sc.track.title,
        difficulty: cfg.chart.difficulty,
        jump: cfg.chart.jump,
        score: summary.score,
        rank: summary.rank,
        hitRate: summary.hitRate,
        maxCombo: summary.maxCombo,
        playSec,
        moveM,
        completed,
      });
      book = r.book;
      previous = r.previous;
      isBest = r.isBest;
      writeText(RECORDS_KEY, JSON.stringify(book));
      renderRecords();
      showSongRows();
    }
    showResult(summary, { moveM, isBest, previous });
    scene = { name: 'result', calib: sc.calib, since: now };
    resultLostSince = -1;
    handsUp.reset();
    dwell.reset();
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
      endPlay(scene, performance.now(), false);
      return;
    }
    renderRecords();
    settingsOpen = true;
    startOverlay.classList.add('settings-mode');
    startButton.disabled = false;
    startButton.textContent = '決定';
    startOverlay.hidden = false;
  });
  /** 設定欄の値を反映し、曲が変わっていれば読み込み直す */
  const applySelection = () => {
    applyPlaySettings();
    const next = selectedSource();
    if (next.key !== loadedKey) {
      loadedKey = next.key;
      void loadTrack(next.source);
    } else {
      makeChart();
    }
  };
  onSettingsDone = () => {
    resumeAudio();
    applySelection();
    startOverlay.hidden = true;
    settingsOpen = false;
    handsUp.reset();
    dwell.reset();
  };

  // ---- 離れたままの操作：手をかざして押すボタン ----
  /** 選べる曲（内蔵ビートと、ライブラリの曲） */
  const songChoices = () => ['beat', ...songs.map(songValue)];
  const menuLabel = (id: MenuSpot['id']): string =>
    id === 'prev'
      ? '◀\n前の曲'
      : id === 'next'
        ? '▶\n次の曲'
        : id === 'measure'
          ? '体格を\n測り直す'
          : `難しさ\n${DIFFICULTIES[cfg.chart.difficulty].label}`;

  /** ボタンを描き、押されたものがあれば処理する。押されたら true */
  const updateMenu = (pose: PoseFrame, calib: Calibration, now: number): boolean => {
    const many = songChoices().length > 1;
    const spots = layoutMenu(calib.body, calib.aspect, cfg.targets, cfg.menu.radius).filter(
      (s) => many || (s.id !== 'prev' && s.id !== 'next'),
    );
    const hands = [LM.LEFT_WRIST, LM.RIGHT_WRIST].map((i) => pose.joints[i] ?? { x: 0, y: 0, v: 0 });
    const state = dwell.update(spots, hands, calib.aspect, now);
    for (const s of spots) renderer.drawMenuButton(s.x, s.y, s.radius, menuLabel(s.id), state.progress[s.id] ?? 0);
    const id = state.pressed as MenuSpot['id'] | null;
    if (!id) return false;
    hitSound.setVolume(cfg.hitSoundVolume);
    hitSound.tick();
    if (id === 'measure') {
      // 遊ぶ人が交代したとき：体格の測定からやり直す
      resultEl.hidden = true;
      calibrator.reset();
      scene = { name: 'calibrating' };
      return true;
    }
    if (id === 'difficulty') {
      const ids = Object.keys(DIFFICULTIES);
      optDifficulty.value = ids[(ids.indexOf(optDifficulty.value) + 1) % ids.length]!;
    } else {
      const choices = songChoices();
      const i = Math.max(0, choices.indexOf(optSong.value));
      optSong.value = choices[(i + (id === 'next' ? 1 : -1) + choices.length) % choices.length]!;
    }
    showSongRows();
    applySelection();
    return true;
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
        renderer.drawTargets(scene.calib.targets, 0.35);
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
        if (player.ctx.state !== 'running') return '画面を1回タップしてください\n（音を出せるようにします）';
        if (updateMenu(pose, scene.calib, now)) return '';
        if (!track || !chart) return trackMessage;
        if (checkHandsUp(pose, scene.calib, now)) startPlay(scene.calib);
        const title = track.title.length > 22 ? `${track.title.slice(0, 21)}…` : track.title;
        const choices = songChoices();
        const place = choices.length > 1 ? `（${choices.indexOf(optSong.value) + 1}/${choices.length}）` : '';
        const best = book.best[bestKey(loadedKey, cfg.chart.difficulty, cfg.chart.jump)];
        const bestLine = best ? `\nベスト ${best.score.toLocaleString()}（${best.rank}）` : '';
        const night = cfg.chart.jump ? '' : '・深夜モード';
        return `両手を上げてスタート\n♪ ${title}${place}\n${Math.round(track.analysis.bpm)} BPM・${DIFFICULTIES[cfg.chart.difficulty].label}${night}${bestLine}`;
      }
      case 'playing': {
        const { session, calib } = scene;
        const songNow = player.songTime(now);
        const origin = noteOrigin(calib.body);

        // 判定は、予測していない姿勢と、その撮影時刻で行う。
        // 画面に出るのが遅れても、体が実際にその位置にあった時刻で判定できる
        const raw = cfg.fakePose ? pose : (tracker?.getPose(now, false) ?? null);
        if (raw) {
          session.feedPose(raw, player.songTimeAt(raw.timeMs) - cfg.judgeOffsetMs / 1000);
          if (songNow >= 0) scene.meter.feed(TRACKED_POINTS.map((tp) => raw.joints[tp.index] ?? { x: 0, y: 0, v: 0 }));
        }
        session.update(songNow);
        hitSound.setVolume(cfg.hitSoundVolume);
        for (const hit of session.takeHits()) {
          hitSound.play(hit);
          if (hit.feverStart) burst = { text: `FEVER ×${cfg.fever.multiplier}`, at: songNow };
          else if (hit.grade !== 'miss' && hit.kind !== 'step' && isMilestone(hit.combo)) burst = { text: `${hit.combo} COMBO!`, at: songNow };
        }

        const beats = scene.track.analysis.beats;
        while (scene.beatIndex + 1 < beats.length && beats[scene.beatIndex + 1]!.time <= songNow) scene.beatIndex++;
        const beat = beats[scene.beatIndex];
        const nextBeat = beats[scene.beatIndex + 1];
        const beatPhase = beat && nextBeat && songNow >= beat.time ? (songNow - beat.time) / (nextBeat.time - beat.time) : 1;

        // フィーバー中は背景を光らせる。入りと終わりはなめらかに
        const feverLeft = session.fever.remaining(songNow);
        if (feverLeft > 0) {
          const sec = cfg.fever.durationSec;
          const strength = Math.min(1, (feverLeft * sec) / 0.6, ((1 - feverLeft) * sec) / 0.25);
          renderer.drawFever(origin, strength, 1 - beatPhase, songNow);
        }
        renderer.drawTargets(calib.targets, 0.3);
        if (beat && beatPhase < 1) renderer.drawBeatPulse(origin, beatPhase, beat.indexInBar === 0);
        renderer.drawSlides(calib.targets, origin, session.visibleSlides(songNow));
        const visible = session.visibleNotes(songNow);
        renderer.drawNotes(calib.targets, origin, visible);
        renderer.drawJumpNotes(calib.targets, origin, visible);
        const dash = session.visibleDash(songNow);
        if (dash) renderer.drawDash(calib.targets, origin, dash, songNow);
        hud.classList.toggle('dash', dash?.active === true);
        renderer.drawEffects(
          calib.targets,
          session.effects.map((e) => ({ target: e.target, grade: e.grade, age: songNow - e.at, id: e.id })),
        );
        if (burst) renderer.drawBurst(origin, burst.text, songNow - burst.at);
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
        // フィーバーのゲージ。フィーバー中は残り時間を表す
        const feverShow = Math.round((feverLeft > 0 ? feverLeft : session.fever.gauge) * 200) * (feverLeft > 0 ? -1 : 1);
        if (feverShow !== shownFever) {
          shownFever = feverShow;
          hudFeverBar.style.width = `${Math.abs(feverShow) / 2}%`;
          hud.classList.toggle('fever', feverLeft > 0);
        }
        const lastNote = scene.chart.notes.at(-1)?.time ?? 0;
        const endAt = Math.min(scene.track.analysis.duration, lastNote + 2.5);
        hudProgress.style.width = `${Math.max(0, Math.min(1, songNow / endAt)) * 100}%`;

        if (songNow >= endAt) {
          endPlay(scene, now, true);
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
        renderer.drawTargets(scene.calib.targets, 0.2);
        // しばらく画面の外へ出たら、遊ぶ人が交代したとみなして測り直す（待機中と同じ）
        if (pose) resultLostSince = -1;
        else if (resultLostSince < 0) resultLostSince = now;
        else if (now - resultLostSince > cfg.calibration.lostResetMs) {
          resultLostSince = -1;
          resultEl.hidden = true;
          calibrator.reset();
          scene = { name: 'calibrating' };
          return '';
        }
        // 終わった直後の姿勢で誤って反応しないよう、少し待ってから受け付ける
        if (!pose || now - scene.since < 1500) return '';
        const { calib } = scene;
        if (updateMenu(pose, calib, now)) {
          // 曲や難しさを変えたら、リザルトを閉じて待機に戻る（測り直しのときは、測定の画面へ移っている）
          resultEl.hidden = true;
          if ((scene as Scene).name === 'result') scene = { name: 'standby', calib, lostSince: -1 };
          return '';
        }
        if (track && chart && checkHandsUp(pose, scene.calib, now)) startPlay(scene.calib);
        return '';
      }
    }
  };

  /** 合成した姿勢。待機中は 9秒周期で両手を上げ、プレイ中は譜面どおりに動く（7つに1つは取り逃す） */
  const fakeFrame = (now: number): PoseFrame => {
    if (scene.name === 'playing') {
      const t = player.songTimeAt(now) - cfg.judgeOffsetMs / 1000;
      return { joints: poseForNotes(scene.chart.notes, scene.calib.targets, t, 0.12, (i) => i % 7 === 6, noteOrigin(scene.calib.body), scene.chart.dashes), timeMs: now };
    }
    const frame = fakePose(now);
    // 手をかざす操作の確認用：9秒周期のはじめに、左手を「難しさ」、続けて右手を「次の曲」へかざす
    if (cfg.fakeMenu && (scene.name === 'standby' || scene.name === 'result')) {
      const t = now % 9000;
      const spots = layoutMenu(scene.calib.body, scene.calib.aspect, cfg.targets, cfg.menu.radius);
      const put = (id: MenuSpot['id'], wrist: number) => {
        const s = spots.find((x) => x.id === id)!;
        frame.joints[wrist] = { x: s.x, y: s.y, v: 0.9 };
      };
      if (cfg.fakeMenu === 'measure') {
        if (t > 500 && t < 1800) put('measure', LM.RIGHT_WRIST);
      } else if (t > 500 && t < 1800) put('difficulty', LM.LEFT_WRIST);
      else if (t > 2200 && t < 3500) put('next', LM.RIGHT_WRIST);
    }
    return frame;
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
