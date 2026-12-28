// プレイの記録。ベストスコア、履歴、日ごとの運動量、連続日数。
// ここは計算だけを受け持ち、保存（localStorage）は呼び出す側が行う。記録は端末の外へ出さない。

export interface PlayRecord {
  /** プレイを終えた時刻（1970年からのミリ秒） */
  at: number;
  /** 曲を見分けるキー */
  songKey: string;
  title: string;
  /** 難しさの ID と、ジャンプのあり・なし */
  difficulty: string;
  jump: boolean;
  score: number;
  rank: string;
  hitRate: number;
  maxCombo: number;
  /** 体を動かしていた時間（秒） */
  playSec: number;
  /** 手足が動いた道のりの目安（メートル） */
  moveM: number;
  /** 曲の最後までプレイしたか。途中でやめた回は、ベストには数えない */
  completed: boolean;
}

export interface Best {
  score: number;
  rank: string;
  at: number;
}

export interface DayTotal {
  plays: number;
  sec: number;
  moveM: number;
}

export interface RecordBook {
  version: 1;
  /** 古い順。多くなったら古いものから捨てる */
  plays: PlayRecord[];
  best: Record<string, Best>;
  /** 日付（YYYY-MM-DD、端末の時刻）ごとの合計 */
  days: Record<string, DayTotal>;
}

const MAX_PLAYS = 200;
const MAX_DAYS = 400;

export function emptyBook(): RecordBook {
  return { version: 1, plays: [], best: {}, days: {} };
}

/** 保存してあった文字列から記録を読む。壊れていたら空の記録にする */
export function parseBook(text: string | null): RecordBook {
  if (!text) return emptyBook();
  try {
    const v = JSON.parse(text) as Partial<RecordBook> | null;
    if (!v || v.version !== 1 || !Array.isArray(v.plays) || typeof v.best !== 'object' || typeof v.days !== 'object') {
      return emptyBook();
    }
    return { version: 1, plays: v.plays, best: v.best ?? {}, days: v.days ?? {} };
  } catch {
    return emptyBook();
  }
}

/** ベストを比べる単位（同じ曲・同じ難しさ・同じジャンプ設定） */
export function bestKey(songKey: string, difficulty: string, jump: boolean): string {
  return `${songKey}|${difficulty}|${jump ? 'jump' : 'nojump'}`;
}

/** 端末の時刻での日付（YYYY-MM-DD） */
export function dayKey(at: number): string {
  const d = new Date(at);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** 1回のプレイを記録に足す。ベストを更新したかと、それまでのベストを返す */
export function addPlay(book: RecordBook, rec: PlayRecord): { book: RecordBook; isBest: boolean; previous: Best | null } {
  const key = bestKey(rec.songKey, rec.difficulty, rec.jump);
  const previous = book.best[key] ?? null;
  const isBest = rec.completed && rec.score > 0 && (!previous || rec.score > previous.score);
  const best = isBest ? { ...book.best, [key]: { score: rec.score, rank: rec.rank, at: rec.at } } : book.best;

  const day = dayKey(rec.at);
  const old = book.days[day] ?? { plays: 0, sec: 0, moveM: 0 };
  let days: Record<string, DayTotal> = {
    ...book.days,
    [day]: { plays: old.plays + 1, sec: old.sec + rec.playSec, moveM: old.moveM + rec.moveM },
  };
  const keys = Object.keys(days).sort();
  if (keys.length > MAX_DAYS) days = Object.fromEntries(keys.slice(-MAX_DAYS).map((k) => [k, days[k]!]));

  return { book: { version: 1, plays: [...book.plays, rec].slice(-MAX_PLAYS), best, days }, isBest, previous };
}

/** 今日まで（今日まだなら昨日まで）何日続けて遊んでいるか */
export function streakDays(book: RecordBook, now: number): number {
  const DAY = 86_400_000;
  const noon = new Date(now);
  noon.setHours(12, 0, 0, 0);
  let t = noon.getTime();
  if (!book.days[dayKey(t)]) t -= DAY;
  let n = 0;
  while (book.days[dayKey(t)]) {
    n++;
    t -= DAY;
  }
  return n;
}

/** これまでの合計 */
export function totals(book: RecordBook): DayTotal {
  const out = { plays: 0, sec: 0, moveM: 0 };
  for (const d of Object.values(book.days)) {
    out.plays += d.plays;
    out.sec += d.sec;
    out.moveM += d.moveM;
  }
  return out;
}

/** 秒を「3分20秒」の形にする */
export function formatDuration(sec: number): string {
  const s = Math.round(sec);
  if (s < 60) return `${s}秒`;
  const m = Math.floor(s / 60);
  if (m < 60) return s % 60 === 0 ? `${m}分` : `${m}分${s % 60}秒`;
  return `${Math.floor(m / 60)}時間${m % 60}分`;
}

/** 道のりを「120 m」「1.2 km」の形にする */
export function formatDistance(m: number): string {
  return m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m)} m`;
}
