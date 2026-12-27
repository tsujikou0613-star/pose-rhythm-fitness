/** 画面スリープを防ぐ。タブが非表示になると解除されるので、復帰時に取り直す */
export function keepScreenAwake(): void {
  if (!('wakeLock' in navigator)) return;
  const acquire = () => {
    navigator.wakeLock.request('screen').catch(() => {
      // 省電力モードなどで拒否されることがある。遊べなくなるわけではないので無視する
    });
  };
  acquire();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') acquire();
  });
}
