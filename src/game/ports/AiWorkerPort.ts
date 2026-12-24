import { boardFromMoves } from '../../engine/rules';
import type { AiEngineClient } from '../aiEngineClient';
import { MIN_AI_DELAY_MS_MAX, MIN_AI_DELAY_MS_MIN } from '../constants';
import type {
  MoveRequestContext,
  PlayerPort,
  PortMoveResult,
} from '../playerPort';

export type AiMoveClientPort = Pick<
  AiEngineClient,
  'requestMove' | 'cancelMove'
>;

export interface AiWorkerPortOptions {
  readonly id: string;
  readonly label: string;
  readonly client: AiMoveClientPort;
  readonly minDelayMs?: number;
  readonly maxDelayMs?: number;
  readonly rng?: () => number;
}

interface ActiveDelay {
  readonly timer: ReturnType<typeof setTimeout>;
  readonly cancelResolve: () => void;
}

function nowMs(): number {
  return typeof performance !== 'undefined' &&
    typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

/**
 * AI Web Worker 行動埠：包裝共用 `AiEngineClient`，
 * 並以 `startedAt` 基準補足 380–500ms 最短自然回應節奏（搜尋已超時則不額外等待）。
 */
export class AiWorkerPort implements PlayerPort {
  readonly id: string;
  readonly kind = 'ai-worker' as const;
  readonly label: string;
  private readonly client: AiMoveClientPort;
  private readonly minDelayMs: number;
  private readonly maxDelayMs: number;
  private readonly rng: () => number;
  private readonly activeRequestIds = new Set<number>();
  private readonly activeDelays = new Map<number, ActiveDelay>();

  constructor(options: AiWorkerPortOptions) {
    this.id = options.id;
    this.label = options.label;
    this.client = options.client;
    this.minDelayMs = options.minDelayMs ?? MIN_AI_DELAY_MS_MIN;
    this.maxDelayMs = options.maxDelayMs ?? MIN_AI_DELAY_MS_MAX;
    this.rng = options.rng ?? Math.random;
  }

  async requestMove(ctx: MoveRequestContext): Promise<PortMoveResult | null> {
    if (ctx.signal.aborted) {
      return null;
    }

    const requestId = ctx.requestId;
    const startedAt = nowMs();
    const span = Math.max(0, this.maxDelayMs - this.minDelayMs);
    const targetDelayMs = this.minDelayMs + this.rng() * span;

    const onAbort = () => {
      this.cancel(requestId);
    };
    this.activeRequestIds.add(requestId);
    ctx.signal.addEventListener('abort', onAbort, { once: true });

    try {
      const cells = ctx.cells
        ? ctx.cells.slice()
        : boardFromMoves(ctx.boardSize, ctx.moves).cells;

      const result = await this.client.requestMove({
        requestId,
        boardSize: ctx.boardSize,
        cells,
        ruleMode: ctx.ruleMode,
        color: ctx.color,
        difficulty: ctx.difficulty,
        timeBudgetMs: ctx.timeBudgetMs,
        signal: ctx.signal,
      });

      if (ctx.signal.aborted || !result) {
        return null;
      }

      const elapsedSinceStart = nowMs() - startedAt;
      const remainingDelayMs = Math.max(
        0,
        Math.round(targetDelayMs - elapsedSinceStart),
      );
      if (remainingDelayMs > 0) {
        await this.sleepCancellable(requestId, remainingDelayMs);
      }

      if (ctx.signal.aborted) {
        return null;
      }

      return {
        requestId,
        move: result.move ? { row: result.move.row, col: result.move.col } : null,
        elapsedMs: result.elapsedMs,
        noLegalMoves: result.noLegalMoves,
        vcfFound: result.vcfFound,
      };
    } finally {
      ctx.signal.removeEventListener('abort', onAbort);
      this.clearDelay(requestId);
      this.activeRequestIds.delete(requestId);
    }
  }

  cancel(requestId?: number): void {
    if (requestId === undefined) {
      const ids = Array.from(this.activeRequestIds);
      for (const id of ids) {
        this.cancelSingle(id);
      }
      return;
    }
    this.cancelSingle(requestId);
  }

  dispose(): void {
    this.cancel();
  }

  private cancelSingle(requestId: number): void {
    this.clearDelay(requestId);
    if (this.activeRequestIds.has(requestId)) {
      this.activeRequestIds.delete(requestId);
      this.client.cancelMove(requestId);
    }
  }

  private sleepCancellable(requestId: number, delayMs: number): Promise<void> {
    return new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        this.activeDelays.delete(requestId);
        resolve();
      }, delayMs);
      this.activeDelays.set(requestId, {
        timer,
        cancelResolve: resolve,
      });
    });
  }

  private clearDelay(requestId: number): void {
    const active = this.activeDelays.get(requestId);
    if (!active) return;
    this.activeDelays.delete(requestId);
    clearTimeout(active.timer);
    active.cancelResolve();
  }
}
