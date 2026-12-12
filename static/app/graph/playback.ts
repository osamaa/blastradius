/**
 * The shockwave clock. One instance per Studio; the canvas reads `time` every
 * frame, React subscribes to the coarse snapshot (which wave, playing or not).
 *
 * Timeline (milliseconds at 1x):
 *   0 .. EPICENTRE                      the epicentre breaks
 *   wave n starts at EPICENTRE + (n-1) * WAVE
 *     + TRAVEL                          the pulse reaches the wave's nodes
 *     + TRAVEL + BURST                  their rings have settled
 *
 * With reduced motion nothing is interpolated: the clock only ever jumps to the
 * end of a wave, where the picture is static, so the same information is shown
 * one wave at a time with the step buttons (or all at once).
 */

export const TIMING = { epicentre: 900, wave: 1500, travel: 800, burst: 700, ring: 1300 } as const;

export interface PlaybackSnapshot {
  /** 0 = only the epicentre is shown; n = wave n is under way or done. */
  wave: number;
  /** Number of waves after the epicentre in this simulation (0 to 3). */
  waves: number;
  playing: boolean;
  /** true when every wave has landed. */
  done: boolean;
  rate: number;
  reduced: boolean;
}

export class Playback {
  time = 0;
  private waves = 0;
  private playing = false;
  private rate = 1;
  private reduced = false;
  private snapshot: PlaybackSnapshot = { wave: 0, waves: 0, playing: false, done: true, rate: 1, reduced: false };
  private listeners = new Set<() => void>();

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): PlaybackSnapshot => this.snapshot;

  get duration(): number {
    return this.waveEnd(this.waves);
  }

  waveStart(wave: number): number {
    return wave <= 0 ? 0 : TIMING.epicentre + (wave - 1) * TIMING.wave;
  }

  waveEnd(wave: number): number {
    return wave <= 0 ? TIMING.epicentre : TIMING.epicentre + wave * TIMING.wave;
  }

  /** When the nodes of a wave are hit. The epicentre is hit at time zero. */
  hitTime(wave: number): number {
    return wave <= 0 ? 0 : this.waveStart(wave) + TIMING.travel;
  }

  /** true while something on the canvas is still moving. */
  get animating(): boolean {
    return this.playing;
  }

  setReducedMotion(reduced: boolean): void {
    if (this.reduced === reduced) return;
    this.reduced = reduced;
    if (reduced && this.playing) this.seekToEnd();
    this.publish();
  }

  /** Start a new simulation: `waves` waves after the epicentre. */
  load(waves: number, autoplay: boolean): void {
    this.waves = Math.max(0, Math.floor(waves));
    this.time = 0;
    this.playing = false;
    if (autoplay) this.play();
    else this.seekToEnd();
  }

  play(): void {
    if (this.reduced) {
      this.seekToEnd();
      return;
    }
    if (this.time >= this.duration) this.time = 0;
    this.playing = true;
    this.publish();
  }

  pause(): void {
    this.playing = false;
    this.publish();
  }

  replay(): void {
    this.time = 0;
    this.playing = false;
    this.play();
  }

  setRate(rate: number): void {
    this.rate = rate;
    this.publish();
  }

  seekToEnd(): void {
    this.time = this.duration;
    this.playing = false;
    this.publish();
  }

  /** Show everything up to and including `wave`, paused. */
  seekToWave(wave: number): void {
    const target = Math.max(0, Math.min(this.waves, wave));
    this.time = this.waveEnd(target);
    this.playing = false;
    this.publish();
  }

  stepForward(): void {
    this.seekToWave(this.settledWave() + 1);
  }

  stepBack(): void {
    const current = this.currentWave();
    // Mid-wave, "back" first rewinds to the end of the previous wave.
    this.seekToWave(current - 1);
  }

  /** Called by the canvas once per frame with the real elapsed milliseconds. */
  advance(elapsedMs: number): void {
    if (!this.playing) return;
    this.time = Math.min(this.duration, this.time + Math.max(0, Math.min(elapsedMs, 100)) * this.rate);
    if (this.time >= this.duration) this.playing = false;
    this.publish();
  }

  /** The wave that is under way or done at the current time. */
  currentWave(): number {
    let wave = 0;
    for (let w = 1; w <= this.waves; w++) if (this.time > this.waveStart(w)) wave = w;
    return wave;
  }

  /** The last wave that has completely landed. */
  private settledWave(): number {
    let wave = -1;
    for (let w = 0; w <= this.waves; w++) if (this.time >= this.waveEnd(w)) wave = w;
    return Math.max(0, wave);
  }

  private publish(): void {
    const next: PlaybackSnapshot = {
      wave: this.currentWave(),
      waves: this.waves,
      playing: this.playing,
      done: this.time >= this.duration,
      rate: this.rate,
      reduced: this.reduced,
    };
    const prev = this.snapshot;
    if (
      prev.wave === next.wave &&
      prev.waves === next.waves &&
      prev.playing === next.playing &&
      prev.done === next.done &&
      prev.rate === next.rate &&
      prev.reduced === next.reduced
    ) {
      return;
    }
    this.snapshot = next;
    for (const listener of this.listeners) listener();
  }
}
