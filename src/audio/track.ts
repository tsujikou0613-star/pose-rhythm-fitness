// 「音源」と「拍の情報」の型。
//
// このゲームでは、曲を次の2つに分けて扱う。
//   1. 音そのもの（AudioBuffer）
//   2. 拍の情報（どの時刻に拍があり、どれくらい盛り上がっているか）
// 譜面は 2 だけから自動生成する（src/game/chart.ts）。
// そのため、内蔵のビートでも、端末内の曲ファイルでも、
// 「拍の情報」さえ用意できれば同じ仕組みで遊べる。

/** 1拍ぶんの情報 */
export interface Beat {
  /** 曲の先頭からの秒数 */
  time: number;
  /** その付近の盛り上がり（0〜1）。ノーツの密度を決めるのに使う */
  energy: number;
  /** 小節の中の何拍目か（0〜3）。0 が小節の頭 */
  indexInBar: number;
  /** この拍と次の拍の中間（裏拍）に音の立ち上がりがあるか（0〜1）。8分のノーツを置く目安 */
  offbeat: number;
}

export interface TrackAnalysis {
  bpm: number;
  beats: Beat[];
  /** 曲の長さ（秒） */
  duration: number;
}

export interface Track {
  title: string;
  buffer: AudioBuffer;
  analysis: TrackAnalysis;
}

/** 音源の供給元。内蔵ビート、曲ファイルなどを差し替えられるようにするための口 */
export interface TrackSource {
  readonly title: string;
  /** 音を用意し、拍の情報を求める。時間がかかることがある */
  load(ctx: BaseAudioContext, onProgress?: (message: string) => void): Promise<Track>;
}
