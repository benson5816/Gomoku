import type { Coord } from '../../engine/types';
import type {
  MoveRequestContext,
  PlayerPort,
  PortMoveResult,
} from '../playerPort';

interface PendingHumanMove {
  readonly requestId: number;
  readonly resolve: (result: PortMoveResult | null) => void;
  readonly cleanupAbort: () => void;
}

/**
 * 本機玩家輸入埠：維持單一待決落子 Promise，
 * 僅於上層通過合法性／禁手檢查後呼叫 `submitMove` 才會消耗該回合。
 */
export class HumanLocalPort implements PlayerPort {
  readonly id: string;
  readonly kind = 'human-local' as const;
  readonly label: string;
  private pending: PendingHumanMove | null = null;

  constructor(id: string, label = '玩家') {
    this.id = id;
    this.label = label;
  }

  requestMove(ctx: MoveRequestContext): Promise<PortMoveResult | null> {
    this.cancel();
    if (ctx.signal.aborted) {
      return Promise.resolve(null);
    }

    return new Promise<PortMoveResult | null>((resolve) => {
      const onAbort = () => {
        this.cancel(ctx.requestId);
      };
      ctx.signal.addEventListener('abort', onAbort, { once: true });
      this.pending = {
        requestId: ctx.requestId,
        resolve,
        cleanupAbort: () => {
          ctx.signal.removeEventListener('abort', onAbort);
        },
      };
    });
  }

  submitMove(coord: Coord): boolean {
    if (!this.pending) {
      return false;
    }
    const current = this.pending;
    this.pending = null;
    current.cleanupAbort();
    current.resolve({
      requestId: current.requestId,
      move: { row: coord.row, col: coord.col },
    });
    return true;
  }

  cancel(requestId?: number): void {
    if (!this.pending) return;
    if (requestId !== undefined && this.pending.requestId !== requestId) {
      return;
    }
    const current = this.pending;
    this.pending = null;
    current.cleanupAbort();
    current.resolve(null);
  }

  dispose(): void {
    this.cancel();
  }
}
