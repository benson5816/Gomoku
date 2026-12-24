import { describe, expect, it } from 'vitest';
import { createSoundManager } from '../../src/game/sound';
import type {
  AudioContextLike,
  BiquadFilterNodeLike,
  BufferSourceNodeLike,
  GainNodeLike,
  OscillatorNodeLike,
} from '../../src/game/sound';

interface TrackedNode {
  kind: string;
  disconnected: boolean;
  onended?: (() => void) | null;
}

class FakeAudioContext implements AudioContextLike {
  state: AudioContextState | string;
  currentTime = 0;
  sampleRate = 44100;
  destination = {};
  resumeCalls = 0;
  closeCalls = 0;
  shouldThrowNode = false;
  resumeRejects = false;
  readonly nodes: TrackedNode[] = [];

  constructor(initialState: AudioContextState | string = 'running') {
    this.state = initialState;
  }

  resume(): Promise<void> {
    this.resumeCalls += 1;
    if (this.resumeRejects) {
      return Promise.reject(new Error('NotAllowedError'));
    }
    this.state = 'running';
    return Promise.resolve();
  }

  close(): Promise<void> {
    this.closeCalls += 1;
    this.state = 'closed';
    return Promise.resolve();
  }

  createGain(): GainNodeLike {
    if (this.shouldThrowNode) throw new Error('gain error');
    const tracked: TrackedNode = { kind: 'gain', disconnected: false };
    this.nodes.push(tracked);
    return {
      gain: {
        setValueAtTime: () => {},
        exponentialRampToValueAtTime: () => {},
      },
      connect: () => {},
      disconnect: () => {
        tracked.disconnected = true;
      },
    };
  }

  createOscillator(): OscillatorNodeLike {
    if (this.shouldThrowNode) throw new Error('osc error');
    const tracked: TrackedNode = {
      kind: 'oscillator',
      disconnected: false,
      onended: null,
    };
    this.nodes.push(tracked);
    const node: OscillatorNodeLike = {
      type: 'sine',
      frequency: {
        setValueAtTime: () => {},
        exponentialRampToValueAtTime: () => {},
      },
      get onended() {
        return tracked.onended ?? null;
      },
      set onended(fn) {
        tracked.onended = fn;
      },
      connect: () => {},
      disconnect: () => {
        tracked.disconnected = true;
      },
      start: () => {},
      stop: () => {},
    };
    return node;
  }

  createBiquadFilter(): BiquadFilterNodeLike {
    if (this.shouldThrowNode) throw new Error('filter error');
    const tracked: TrackedNode = { kind: 'filter', disconnected: false };
    this.nodes.push(tracked);
    return {
      type: 'lowpass',
      frequency: {
        setValueAtTime: () => {},
        exponentialRampToValueAtTime: () => {},
      },
      Q: {
        setValueAtTime: () => {},
        exponentialRampToValueAtTime: () => {},
      },
      connect: () => {},
      disconnect: () => {
        tracked.disconnected = true;
      },
    };
  }

  createBufferSource(): BufferSourceNodeLike {
    if (this.shouldThrowNode) throw new Error('bufferSource error');
    const tracked: TrackedNode = {
      kind: 'bufferSource',
      disconnected: false,
      onended: null,
    };
    this.nodes.push(tracked);
    return {
      buffer: null,
      get onended() {
        return tracked.onended ?? null;
      },
      set onended(fn) {
        tracked.onended = fn;
      },
      connect: () => {},
      disconnect: () => {
        tracked.disconnected = true;
      },
      start: () => {},
      stop: () => {},
    };
  }

  createBuffer(
    _channels: number,
    length: number,
    _sampleRate: number,
  ): AudioBuffer {
    const channelData = new Float32Array(length);
    return {
      getChannelData: () => channelData,
    } as unknown as AudioBuffer;
  }

  triggerAllEnded(): void {
    for (const node of this.nodes) {
      node.onended?.();
    }
  }
}

describe('sound', () => {
  it('never instantiates AudioContext before unlock()', () => {
    let created = 0;
    const manager = createSoundManager({
      createAudioContext: () => {
        created += 1;
        return new FakeAudioContext();
      },
    });
    manager.playStonePlace('black');
    manager.playForbidden();
    manager.playWin();
    manager.playLose();
    manager.playDraw();
    expect(created).toBe(0);
  });

  it('acts as a silent no-op when AudioContext is missing or throws', () => {
    const missing = createSoundManager({ createAudioContext: () => null });
    expect(() => {
      missing.unlock();
      missing.playStonePlace('black');
      missing.playForbidden();
      missing.playWin();
      missing.playLose();
      missing.playDraw();
      missing.dispose();
    }).not.toThrow();

    const throwing = createSoundManager({
      createAudioContext: () => {
        throw new Error('AudioContext disabled');
      },
    });
    expect(() => {
      throwing.unlock();
      throwing.playStonePlace('white');
      throwing.playWin();
    }).not.toThrow();
  });

  it('guards playback when context is suspended and handles rejected resume silently', async () => {
    const fakeCtx = new FakeAudioContext('suspended');
    fakeCtx.resumeRejects = true;
    const manager = createSoundManager({
      createAudioContext: () => fakeCtx,
    });

    manager.unlock();
    expect(fakeCtx.resumeCalls).toBe(1);

    manager.playStonePlace('black');
    expect(fakeCtx.nodes.length).toBe(0);
    expect(fakeCtx.resumeCalls).toBe(2);

    // 等待微任務確認不會拋出未捕獲 rejection
    await Promise.resolve();
  });

  it('synthesizes all sounds when running, disconnects nodes onended, and honors mute', () => {
    const fakeCtx = new FakeAudioContext('running');
    const manager = createSoundManager({
      createAudioContext: () => fakeCtx,
    });
    manager.unlock();

    manager.playStonePlace('black');
    manager.playStonePlace('white');
    manager.playForbidden();
    manager.playWin();
    manager.playLose();
    manager.playDraw();
    expect(fakeCtx.nodes.length).toBeGreaterThan(10);

    fakeCtx.triggerAllEnded();
    expect(fakeCtx.nodes.every((n) => n.disconnected)).toBe(true);

    const countBeforeMute = fakeCtx.nodes.length;
    manager.setMuted(true);
    expect(manager.isMuted()).toBe(true);
    manager.playStonePlace('black');
    manager.playWin();
    expect(fakeCtx.nodes.length).toBe(countBeforeMute);

    manager.setMuted(false);
    manager.playForbidden();
    expect(fakeCtx.nodes.length).toBeGreaterThan(countBeforeMute);

    fakeCtx.shouldThrowNode = true;
    expect(() => manager.playStonePlace('black')).not.toThrow();

    manager.dispose();
    expect(fakeCtx.closeCalls).toBe(1);
  });
});
