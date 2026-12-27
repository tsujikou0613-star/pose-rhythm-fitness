import type { AppConfig } from './config';

/** フロントカメラを起動して video 要素に流す。映像は端末内でのみ使い、どこにも送信しない */
export async function startCamera(video: HTMLVideoElement, cfg: AppConfig): Promise<void> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error(
      'このページではカメラを使えません。HTTPS（または localhost）で開いているか確認してください。',
    );
  }

  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        facingMode: 'user',
        width: { ideal: cfg.camera.width },
        height: { ideal: cfg.camera.height },
        frameRate: { ideal: cfg.camera.frameRate },
      },
    });
  } catch (err) {
    throw new Error(describeCameraError(err));
  }

  video.srcObject = stream;
  await video.play();
  if (video.videoWidth === 0) {
    await new Promise<void>((resolve) => {
      video.addEventListener('loadedmetadata', () => resolve(), { once: true });
    });
  }
}

/**
 * カメラから実際に届いたフレーム数を数える（デバッグ用）。
 * 暗い場所ではカメラ側が露出を稼ぐためにフレームレートを落とすことがあり、
 * その場合は認識をいくら速くしても fps は上がらない。
 */
export function countCameraFrames(video: HTMLVideoElement): { count: number; supported: boolean } {
  const counter = { count: 0, supported: 'requestVideoFrameCallback' in video };
  if (!counter.supported) return counter;
  const onFrame = () => {
    counter.count++;
    video.requestVideoFrameCallback(onFrame);
  };
  video.requestVideoFrameCallback(onFrame);
  return counter;
}

function describeCameraError(err: unknown): string {
  const name = err instanceof DOMException ? err.name : '';
  switch (name) {
    case 'NotAllowedError':
      return 'カメラの使用が許可されていません。ブラウザのサイト設定でカメラを許可して、ページを読み込み直してください。';
    case 'NotFoundError':
    case 'OverconstrainedError':
      return 'カメラが見つかりません。';
    case 'NotReadableError':
      return 'カメラを起動できません。ほかのアプリがカメラを使っていないか確認してください。';
    default:
      return `カメラを起動できませんでした。(${err instanceof Error ? err.message : String(err)})`;
  }
}
