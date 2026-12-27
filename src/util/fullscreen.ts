// 全画面表示。ブラウザのアドレスバーやタブを隠して画面を広く使う。
// ホーム画面から起動した場合は最初から全画面相当なので何もしない。

interface WebkitDocument extends Document {
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
}
interface WebkitElement extends HTMLElement {
  webkitRequestFullscreen?: () => Promise<void> | void;
}

/** ホーム画面に追加したアイコンから起動しているか */
export function isStandalone(): boolean {
  return (
    window.matchMedia('(display-mode: standalone), (display-mode: fullscreen)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

export function canFullscreen(): boolean {
  const root = document.documentElement as WebkitElement;
  return typeof root.requestFullscreen === 'function' || typeof root.webkitRequestFullscreen === 'function';
}

export function isFullscreen(): boolean {
  const doc = document as WebkitDocument;
  return Boolean(document.fullscreenElement ?? doc.webkitFullscreenElement);
}

/**
 * 全画面にする。タップなどのユーザー操作の中から呼ぶ必要がある。
 * 対応していない環境や拒否された場合は何もしない（遊べなくなるわけではない）。
 */
export function enterFullscreen(): void {
  if (isStandalone() || isFullscreen()) return;
  const root = document.documentElement as WebkitElement;
  try {
    const result = root.requestFullscreen
      ? root.requestFullscreen({ navigationUI: 'hide' })
      : root.webkitRequestFullscreen?.();
    if (result instanceof Promise) result.catch(() => {});
  } catch {
    // 非対応
  }
}

export function exitFullscreen(): void {
  const doc = document as WebkitDocument;
  try {
    const result = document.exitFullscreen ? document.exitFullscreen() : doc.webkitExitFullscreen?.();
    if (result instanceof Promise) result.catch(() => {});
  } catch {
    // 非対応
  }
}
