/// <reference lib="webworker" />
import { createEngine, type PoseEngine } from './poseEngine';
import type { FromWorker, ToWorker } from './workerProtocol';

// 姿勢認識を描画とは別のスレッドで実行する。
// 認識は1回数十msかかる同期処理なので、メインスレッドで呼ぶと描画がその間止まってしまう。

const scope = self as unknown as DedicatedWorkerGlobalScope;
let engine: PoseEngine | null = null;

const send = (msg: FromWorker, transfer: Transferable[] = []) => scope.postMessage(msg, transfer);

scope.onmessage = (ev: MessageEvent<ToWorker>) => {
  const msg = ev.data;
  if (msg.type === 'init') {
    createEngine(msg.init).then(
      (e) => {
        engine = e;
        send({ type: 'ready', delegate: e.delegate });
      },
      (err: unknown) => send({ type: 'error', message: err instanceof Error ? err.message : String(err) }),
    );
    return;
  }

  // frame
  let data: Float32Array | null = null;
  const t0 = performance.now();
  try {
    data = engine ? engine.detect(msg.bitmap, t0) : null;
  } catch (err) {
    console.error(err);
  } finally {
    msg.bitmap.close();
  }
  send({ type: 'result', id: msg.id, data, detectMs: performance.now() - t0 }, data ? [data.buffer] : []);
};
