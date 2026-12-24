import type { Color } from '../engine/types';

export interface AudioParamLike {
  setValueAtTime(value: number, startTime: number): unknown;
  exponentialRampToValueAtTime(value: number, endTime: number): unknown;
}

export interface AudioNodeLike {
  connect(destination: unknown): unknown;
  disconnect(): void;
}

export interface GainNodeLike extends AudioNodeLike {
  readonly gain: AudioParamLike;
}

export interface OscillatorNodeLike extends AudioNodeLike {
  type: OscillatorType;
  readonly frequency: AudioParamLike;
  onended: (() => void) | null;
  start(when?: number): void;
  stop(when?: number): void;
}

export interface BiquadFilterNodeLike extends AudioNodeLike {
  type: BiquadFilterType;
  readonly frequency: AudioParamLike;
  readonly Q: AudioParamLike;
}

export interface BufferSourceNodeLike extends AudioNodeLike {
  buffer: AudioBuffer | null;
  onended: (() => void) | null;
  start(when?: number): void;
  stop(when?: number): void;
}

export interface AudioContextLike {
  readonly state: AudioContextState | string;
  readonly currentTime: number;
  readonly sampleRate: number;
  readonly destination: unknown;
  resume(): Promise<void>;
  close?(): Promise<void>;
  createGain(): GainNodeLike;
  createOscillator(): OscillatorNodeLike;
  createBiquadFilter(): BiquadFilterNodeLike;
  createBufferSource(): BufferSourceNodeLike;
  createBuffer(
    numberOfChannels: number,
    length: number,
    sampleRate: number,
  ): AudioBuffer;
}

export interface SoundPort {
  unlock(): void;
  playStonePlace(color: Color): void;
  playForbidden(): void;
  playWin(): void;
  playLose(): void;
  playDraw(): void;
  setMuted(muted: boolean): void;
  isMuted(): boolean;
  dispose(): void;
}

export interface SoundManagerOptions {
  readonly initialMuted?: boolean;
  readonly createAudioContext?: () => AudioContextLike | null;
}

function defaultCreateAudioContext(): AudioContextLike | null {
  try {
    if (typeof window === 'undefined') return null;
    const win = window as unknown as {
      AudioContext?: new () => AudioContextLike;
      webkitAudioContext?: new () => AudioContextLike;
    };
    const Ctor = win.AudioContext ?? win.webkitAudioContext;
    if (typeof Ctor !== 'function') return null;
    return new Ctor();
  } catch {
    return null;
  }
}

function safeDisconnect(nodes: readonly AudioNodeLike[]): void {
  for (const node of nodes) {
    try {
      node.disconnect();
    } catch {
      // 忽略已斷開或關閉時的例外
    }
  }
}

/**
 * 純 Web Audio API 音效合成器：
 * - 不於模組載入時建立 `AudioContext`，僅在首次使用者手勢呼叫 `unlock()` 時建立。
 * - 所有播放操作皆受 `ctx.state === 'running'` 與 `try/catch` 保護，確保無警告／無錯誤。
 */
export class SoundManager implements SoundPort {
  private ctx: AudioContextLike | null = null;
  private hasUserGesture = false;
  private muted: boolean;
  private noiseBuffer: AudioBuffer | null = null;
  private readonly createAudioContextFn: () => AudioContextLike | null;

  constructor(options: SoundManagerOptions = {}) {
    this.muted = options.initialMuted ?? false;
    this.createAudioContextFn =
      options.createAudioContext ?? defaultCreateAudioContext;
  }

  unlock(): void {
    this.hasUserGesture = true;
    try {
      if (!this.ctx) {
        this.ctx = this.createAudioContextFn();
        this.noiseBuffer = null;
      }
      if (!this.ctx) return;
      if (this.ctx.state === 'suspended') {
        const res = this.ctx.resume();
        if (res && typeof res.catch === 'function') {
          res.catch(() => {});
        }
      }
      this.ensureNoiseBuffer(this.ctx);
    } catch {
      this.ctx = null;
      this.noiseBuffer = null;
    }
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
  }

  isMuted(): boolean {
    return this.muted;
  }

  playStonePlace(color: Color): void {
    const ctx = this.getReadyContext();
    if (!ctx) return;
    try {
      const now = ctx.currentTime;
      const isBlack = color === 'black';

      // 1. 瞬態木質撞擊雜訊
      const noiseBuffer = this.ensureNoiseBuffer(ctx);
      if (noiseBuffer) {
        const src = ctx.createBufferSource();
        src.buffer = noiseBuffer;
        const filter = ctx.createBiquadFilter();
        filter.type = 'bandpass';
        filter.frequency.setValueAtTime(isBlack ? 2400 : 2800, now);
        filter.Q.setValueAtTime(2.8, now);
        const gain = ctx.createGain();
        gain.gain.setValueAtTime(0.001, now);
        gain.gain.exponentialRampToValueAtTime(0.28, now + 0.001);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.022);
        src.connect(filter);
        filter.connect(gain);
        gain.connect(ctx.destination);
        src.onended = () => safeDisconnect([src, filter, gain]);
        src.start(now);
        src.stop(now + 0.03);
      }

      // 2. 棋子清脆共鳴
      const woodOsc = ctx.createOscillator();
      woodOsc.type = 'triangle';
      woodOsc.frequency.setValueAtTime(isBlack ? 420 : 510, now);
      woodOsc.frequency.exponentialRampToValueAtTime(isBlack ? 185 : 220, now + 0.045);
      const woodGain = ctx.createGain();
      woodGain.gain.setValueAtTime(0.22, now);
      woodGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.055);
      woodOsc.connect(woodGain);
      woodGain.connect(ctx.destination);
      woodOsc.onended = () => safeDisconnect([woodOsc, woodGain]);
      woodOsc.start(now);
      woodOsc.stop(now + 0.06);

      // 3. 棋盤低頻木腔餘韻
      const bodyOsc = ctx.createOscillator();
      bodyOsc.type = 'sine';
      bodyOsc.frequency.setValueAtTime(160, now);
      bodyOsc.frequency.exponentialRampToValueAtTime(95, now + 0.05);
      const bodyGain = ctx.createGain();
      bodyGain.gain.setValueAtTime(0.1, now);
      bodyGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.055);
      bodyOsc.connect(bodyGain);
      bodyGain.connect(ctx.destination);
      bodyOsc.onended = () => safeDisconnect([bodyOsc, bodyGain]);
      bodyOsc.start(now);
      bodyOsc.stop(now + 0.06);
    } catch {
      // 忽略 Web Audio 例外
    }
  }

  playForbidden(): void {
    const ctx = this.getReadyContext();
    if (!ctx) return;
    try {
      const now = ctx.currentTime;
      const offsets = [0, 0.075];
      for (const offset of offsets) {
        const start = now + offset;
        const osc = ctx.createOscillator();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(190, start);
        osc.frequency.exponentialRampToValueAtTime(135, start + 0.06);
        const filter = ctx.createBiquadFilter();
        filter.type = 'lowpass';
        filter.frequency.setValueAtTime(480, start);
        const gain = ctx.createGain();
        gain.gain.setValueAtTime(0.2, start);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.06);
        osc.connect(filter);
        filter.connect(gain);
        gain.connect(ctx.destination);
        osc.onended = () => safeDisconnect([osc, filter, gain]);
        osc.start(start);
        osc.stop(start + 0.07);
      }
    } catch {
      // 忽略 Web Audio 例外
    }
  }

  playWin(): void {
    const ctx = this.getReadyContext();
    if (!ctx) return;
    try {
      const now = ctx.currentTime;
      const freqs = [523.25, 659.25, 783.99, 1046.5];
      freqs.forEach((freq, idx) => {
        const start = now + idx * 0.09;
        const oscSine = ctx.createOscillator();
        oscSine.type = 'sine';
        oscSine.frequency.setValueAtTime(freq, start);
        const gainSine = ctx.createGain();
        gainSine.gain.setValueAtTime(0.001, start);
        gainSine.gain.exponentialRampToValueAtTime(0.14, start + 0.012);
        gainSine.gain.exponentialRampToValueAtTime(0.0001, start + 0.48);
        oscSine.connect(gainSine);
        gainSine.connect(ctx.destination);
        oscSine.onended = () => safeDisconnect([oscSine, gainSine]);
        oscSine.start(start);
        oscSine.stop(start + 0.5);

        const oscTri = ctx.createOscillator();
        oscTri.type = 'triangle';
        oscTri.frequency.setValueAtTime(freq, start);
        const gainTri = ctx.createGain();
        gainTri.gain.setValueAtTime(0.001, start);
        gainTri.gain.exponentialRampToValueAtTime(0.028, start + 0.012);
        gainTri.gain.exponentialRampToValueAtTime(0.0001, start + 0.36);
        oscTri.connect(gainTri);
        gainTri.connect(ctx.destination);
        oscTri.onended = () => safeDisconnect([oscTri, gainTri]);
        oscTri.start(start);
        oscTri.stop(start + 0.38);
      });
    } catch {
      // 忽略 Web Audio 例外
    }
  }

  playLose(): void {
    const ctx = this.getReadyContext();
    if (!ctx) return;
    try {
      const now = ctx.currentTime;
      const freqs = [329.63, 293.66, 261.63];
      freqs.forEach((freq, idx) => {
        const start = now + idx * 0.14;
        const osc = ctx.createOscillator();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, start);
        const filter = ctx.createBiquadFilter();
        filter.type = 'lowpass';
        filter.frequency.setValueAtTime(1200, start);
        const gain = ctx.createGain();
        gain.gain.setValueAtTime(0.001, start);
        gain.gain.exponentialRampToValueAtTime(0.13, start + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.38);
        osc.connect(filter);
        filter.connect(gain);
        gain.connect(ctx.destination);
        osc.onended = () => safeDisconnect([osc, filter, gain]);
        osc.start(start);
        osc.stop(start + 0.4);
      });
    } catch {
      // 忽略 Web Audio 例外
    }
  }

  playDraw(): void {
    const ctx = this.getReadyContext();
    if (!ctx) return;
    try {
      const now = ctx.currentTime;
      const freqs = [392.0, 587.33];
      for (const freq of freqs) {
        const osc = ctx.createOscillator();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, now);
        const gain = ctx.createGain();
        gain.gain.setValueAtTime(0.001, now);
        gain.gain.exponentialRampToValueAtTime(0.1, now + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.35);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.onended = () => safeDisconnect([osc, gain]);
        osc.start(now);
        osc.stop(now + 0.37);
      }
    } catch {
      // 忽略 Web Audio 例外
    }
  }

  dispose(): void {
    if (!this.ctx) return;
    try {
      const res = this.ctx.close?.();
      if (res && typeof res.catch === 'function') {
        res.catch(() => {});
      }
    } catch {
      // 忽略關閉例外
    }
    this.ctx = null;
    this.noiseBuffer = null;
  }

  private getReadyContext(): AudioContextLike | null {
    if (this.muted || !this.ctx) return null;
    try {
      if (this.ctx.state !== 'running') {
        if (this.hasUserGesture && this.ctx.state === 'suspended') {
          const res = this.ctx.resume();
          if (res && typeof res.catch === 'function') {
            res.catch(() => {});
          }
        }
        return null;
      }
      return this.ctx;
    } catch {
      return null;
    }
  }

  private ensureNoiseBuffer(ctx: AudioContextLike): AudioBuffer | null {
    if (this.noiseBuffer) return this.noiseBuffer;
    try {
      const sampleRate = ctx.sampleRate || 44100;
      const frameCount = Math.max(1, Math.floor(sampleRate * 0.05));
      const buffer = ctx.createBuffer(1, frameCount, sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < frameCount; i++) {
        data[i] = Math.random() * 2 - 1;
      }
      this.noiseBuffer = buffer;
      return buffer;
    } catch {
      return null;
    }
  }
}

export function createSoundManager(options?: SoundManagerOptions): SoundManager {
  return new SoundManager(options);
}

export const soundManager: SoundManager = createSoundManager();
