import type { TrackAnalysis } from './track';

// 曲ライブラリ。読み込んだ曲ファイルを端末の中（IndexedDB）に保存し、次回から選ぶだけで遊べるようにする。
// 曲のデータも解析結果も端末の中だけに置き、外部には送らない。
// 保存できない環境（プライベートブラウズなど）では、開いているあいだだけ覚えておく。

export interface SongInfo {
  id: string;
  title: string;
  /** ファイルの大きさ（バイト） */
  size: number;
  addedAt: number;
  /** 拍の解析結果。一度解析したら保存し、次回からは解析をやり直さない */
  analysis?: TrackAnalysis;
}

const DB_NAME = 'prf-songs';
const META = 'meta';
const DATA = 'data';

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('保存領域を読み書きできませんでした'));
  });
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = tx.onabort = () => reject(tx.error ?? new Error('保存できませんでした'));
  });
}

export class SongLibrary {
  private db: IDBDatabase | null = null;
  /** 保存領域が使えないときの置き場 */
  private readonly memMeta = new Map<string, SongInfo>();
  private readonly memData = new Map<string, ArrayBuffer>();
  private opened: Promise<void> | null = null;

  /** 曲が端末に保存されるか（false なら、開いているあいだだけ覚えている） */
  get persistent(): boolean {
    return this.db !== null;
  }

  private open(): Promise<void> {
    this.opened ??= new Promise<void>((resolve) => {
      try {
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => {
          req.result.createObjectStore(META, { keyPath: 'id' });
          req.result.createObjectStore(DATA);
        };
        req.onsuccess = () => {
          this.db = req.result;
          resolve();
        };
        req.onerror = req.onblocked = () => resolve();
      } catch {
        resolve();
      }
    });
    return this.opened;
  }

  /** 保存してある曲の一覧（追加した順） */
  async list(): Promise<SongInfo[]> {
    await this.open();
    let songs: SongInfo[];
    if (this.db) {
      try {
        songs = await request(this.db.transaction(META).objectStore(META).getAll() as IDBRequest<SongInfo[]>);
      } catch {
        songs = [];
      }
    } else {
      songs = [...this.memMeta.values()];
    }
    return songs.sort((a, b) => a.addedAt - b.addedAt || a.title.localeCompare(b.title));
  }

  /** 曲ファイルを足す。同じファイルがすでにあれば、それを返す */
  async add(file: File): Promise<SongInfo> {
    await this.open();
    const id = `${file.name}/${file.size}/${file.lastModified}`;
    const existing = (await this.list()).find((s) => s.id === id);
    if (existing) return existing;
    const info: SongInfo = { id, title: file.name.replace(/\.[^.]+$/, ''), size: file.size, addedAt: Date.now() };
    const data = await file.arrayBuffer();
    if (this.db) {
      try {
        const tx = this.db.transaction([META, DATA], 'readwrite');
        tx.objectStore(META).put(info);
        tx.objectStore(DATA).put(data, id);
        await done(tx);
        // 空き容量が減っても消されにくくするよう頼む（断られても動く）
        void navigator.storage?.persist?.().catch(() => {});
        return info;
      } catch {
        // 容量が足りないときなどは、開いているあいだだけ覚えておく
      }
    }
    this.memMeta.set(id, info);
    this.memData.set(id, data);
    return info;
  }

  /** 曲のデータ。呼ぶたびに新しい写しを返す（音の展開で中身が使えなくなるため） */
  async data(id: string): Promise<ArrayBuffer> {
    await this.open();
    const mem = this.memData.get(id);
    if (mem) return mem.slice(0);
    if (this.db) {
      const v = await request(this.db.transaction(DATA).objectStore(DATA).get(id) as IDBRequest<ArrayBuffer | undefined>);
      if (v) return v;
    }
    throw new Error('曲のデータが見つかりませんでした\n（もう一度、曲を追加してください）');
  }

  /** 解析結果を保存する */
  async saveAnalysis(id: string, analysis: TrackAnalysis): Promise<void> {
    await this.open();
    const mem = this.memMeta.get(id);
    if (mem) {
      mem.analysis = analysis;
      return;
    }
    if (!this.db) return;
    try {
      const tx = this.db.transaction(META, 'readwrite');
      const store = tx.objectStore(META);
      const info = await request(store.get(id) as IDBRequest<SongInfo | undefined>);
      if (info) store.put({ ...info, analysis });
      await done(tx);
    } catch {
      // 保存できなくても、次回に解析し直すだけ
    }
  }

  async remove(id: string): Promise<void> {
    await this.open();
    this.memMeta.delete(id);
    this.memData.delete(id);
    if (!this.db) return;
    const tx = this.db.transaction([META, DATA], 'readwrite');
    tx.objectStore(META).delete(id);
    tx.objectStore(DATA).delete(id);
    await done(tx);
  }
}
