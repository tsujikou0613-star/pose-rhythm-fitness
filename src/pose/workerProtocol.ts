import type { Delegate } from '../config';
import type { EngineInit } from './poseEngine';

export type ToWorker =
  | { type: 'init'; init: EngineInit }
  | { type: 'frame'; id: number; bitmap: ImageBitmap };

export type FromWorker =
  | { type: 'ready'; delegate: Delegate }
  | { type: 'error'; message: string }
  | { type: 'result'; id: number; data: Float32Array | null; detectMs: number };
