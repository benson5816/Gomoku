import { computeBestMove } from '../engine/ai';
import { boardFromMoves } from '../engine/rules';
import type {
  AiComputeRequest,
  AiRequestKind,
  AiResponse,
  AiSearchOptions,
  AiSearchResult,
  Board,
  BoardSize,
  Color,
  Coord,
  Difficulty,
  RuleMode,
} from '../engine/types';
import { HINT_TIME_BUDGET_MS } from './constants';
import type { HintProvider, MoveRequestContext } from './playerPort';

export interface WorkerLike {
  postMessage(message: AiComputeRequest | { readonly type: 'cancel'; readonly requestId: number }): void;
  terminate(): void;
  setHandlers(handlers: {
    onMessage: (data: AiResponse) => void;
    onError: () => void;
  }): void;
}

export interface AiMoveRequest {
  readonly requestId?: number;
  readonly boardSize: BoardSize;
  readonly cells: Uint8Array;
  readonly ruleMode: RuleMode;
  readonly color: Color;
  readonly difficulty: Difficulty;
  readonly timeBudgetMs?: number;
  readonly signal?: AbortSignal;
}

export interface AiEngineClientOptions {
  readonly createWorker?: () => WorkerLike | null;
  readonly computeFallback?: (
    board: Board,
    options: AiSearchOptions,
  ) => AiSearchResult;
}

interface PendingEntry {
  readonly request: AiComputeRequest;
  readonly kind: AiRequestKind;
  readonly resolve: (result: AiSearchResult | null) => void;
  fallbackTimer: ReturnType<typeof setTimeout> | null;
  viaWorker: boolean;
  cleanupAbort: (() => void) | null;
}

function createDefaultWorker(): WorkerLike | null {
  if (typeof Worker === 'undefined') {
    return null;
  }
  try {
    // 保留靜態字串字面量於 new URL(...)，確保 Vite 於 VITE_BASE=/Gomoku/ 下正確打包 ES Worker
    const worker = new Worker(
      new URL('../engine/aiWorker.ts', import.meta.url),
      { type: 'module' },
    );
    return {
      postMessage(message): void {
        worker.postMessage(message);
      },
      terminate(): void {
        worker.terminate();
      },
      setHandlers(handlers): void {
        worker.onmessage = (event: MessageEvent<AiResponse>) => {
          handlers.onMessage(event.data);
        };
        worker.onerror = () => {
          handlers.onError();
        };
        worker.onmessageerror = () => {
          handlers.onError();
        };
      },
    };
  } catch {
    return null;
  }
}

/**
 * 單例 ES Web Worker AI 客戶端：
 * - 共用單一 Worker 處理落子與提示請求，並使用單調遞增 `requestId` 防止回應錯配。
 * - 取消或搶佔執行中的 Worker 搜尋時立即 `terminate()` 並於下次重建，避免舊搜尋堵塞佇列。
 * - 環境不支援 Worker 或啟動失敗時，靜默切換至 `setTimeout(..., 0)` 主執行緒降級計算。
 */
export class AiEngineClient implements HintProvider {
  private worker: WorkerLike | null = null;
  private workerFailed = false;
  private nextRequestId = 1;
  private activeMoveRequestId: number | null = null;
  private activeHintRequestId: number | null = null;
  private readonly pending = new Map<number, PendingEntry>();
  private readonly createWorkerFn: () => WorkerLike | null;
  private readonly computeFallbackFn: (
    board: Board,
    options: AiSearchOptions,
  ) => AiSearchResult;

  constructor(options: AiEngineClientOptions = {}) {
    this.createWorkerFn = options.createWorker ?? createDefaultWorker;
    this.computeFallbackFn = options.computeFallback ?? computeBestMove;
  }

  allocateRequestId(): number {
    return this.nextRequestId++;
  }

  requestMove(req: AiMoveRequest): Promise<AiSearchResult | null> {
    return this.enqueue('move', req);
  }

  requestHint(ctx: MoveRequestContext): Promise<Coord | null> {
    const cells = ctx.cells
      ? ctx.cells.slice()
      : boardFromMoves(ctx.boardSize, ctx.moves).cells;
    return this.enqueue('hint', {
      requestId: ctx.requestId,
      boardSize: ctx.boardSize,
      cells,
      ruleMode: ctx.ruleMode,
      color: ctx.color,
      difficulty: ctx.difficulty,
      timeBudgetMs: ctx.timeBudgetMs ?? HINT_TIME_BUDGET_MS,
      signal: ctx.signal,
    }).then((result) => (result?.move ? { row: result.move.row, col: result.move.col } : null));
  }

  cancelMove(requestId?: number): void {
    const targetId = requestId ?? this.activeMoveRequestId;
    if (targetId === null) return;
    this.cancelRequest(targetId, 'move');
  }

  cancelHint(requestId?: number): void {
    const targetId = requestId ?? this.activeHintRequestId;
    if (targetId === null) return;
    this.cancelRequest(targetId, 'hint');
  }

  cancelAll(): void {
    const shouldTerminate = Array.from(this.pending.values()).some(
      (entry) => entry.viaWorker,
    );
    const entries = Array.from(this.pending.values());
    this.pending.clear();
    this.activeMoveRequestId = null;
    this.activeHintRequestId = null;

    for (const entry of entries) {
      this.finalizeEntry(entry, null);
    }
    if (shouldTerminate) {
      this.terminateWorker();
    }
  }

  dispose(): void {
    this.cancelAll();
    this.terminateWorker();
  }

  private enqueue(
    kind: AiRequestKind,
    req: AiMoveRequest,
  ): Promise<AiSearchResult | null> {
    const requestId = req.requestId ?? this.allocateRequestId();
    if (requestId >= this.nextRequestId) {
      this.nextRequestId = requestId + 1;
    }

    if (req.signal?.aborted) {
      return Promise.resolve(null);
    }

    // 新請求到來時搶佔既有搜尋（例如快速落子中斷未完成提示），立即釋放 Worker
    if (this.pending.size > 0) {
      this.cancelAll();
    }

    const request: AiComputeRequest = {
      type: 'compute',
      requestId,
      kind,
      boardSize: req.boardSize,
      cells: req.cells.slice(),
      ruleMode: req.ruleMode,
      color: req.color,
      difficulty: req.difficulty,
      ...(req.timeBudgetMs !== undefined ? { timeBudgetMs: req.timeBudgetMs } : {}),
    };

    return new Promise<AiSearchResult | null>((resolve) => {
      const entry: PendingEntry = {
        request,
        kind,
        resolve,
        fallbackTimer: null,
        viaWorker: false,
        cleanupAbort: null,
      };

      if (req.signal) {
        const onAbort = () => {
          this.cancelRequest(requestId, kind);
        };
        req.signal.addEventListener('abort', onAbort, { once: true });
        entry.cleanupAbort = () => {
          req.signal?.removeEventListener('abort', onAbort);
        };
      }

      this.pending.set(requestId, entry);
      if (kind === 'move') {
        this.activeMoveRequestId = requestId;
      } else {
        this.activeHintRequestId = requestId;
      }

      const worker = this.ensureWorker();
      if (worker) {
        entry.viaWorker = true;
        try {
          worker.postMessage(request);
          return;
        } catch {
          this.switchToFallback();
          return;
        }
      }

      this.dispatchFallback(entry);
    });
  }

  private ensureWorker(): WorkerLike | null {
    if (this.workerFailed) return null;
    if (this.worker) return this.worker;
    try {
      const worker = this.createWorkerFn();
      if (!worker) {
        this.workerFailed = true;
        return null;
      }
      worker.setHandlers({
        onMessage: (data) => this.handleMessage(data),
        onError: () => this.switchToFallback(),
      });
      this.worker = worker;
      return worker;
    } catch {
      this.workerFailed = true;
      return null;
    }
  }

  private handleMessage(msg: AiResponse): void {
    if (!msg || typeof msg !== 'object') return;
    const entry = this.pending.get(msg.requestId);
    if (!entry) return;

    if (msg.type === 'result') {
      this.detachEntry(entry);
      this.finalizeEntry(entry, msg.result);
      return;
    }
    if (msg.type === 'error' && entry.viaWorker) {
      this.switchToFallback();
      return;
    }
    this.detachEntry(entry);
    this.finalizeEntry(entry, null);
  }

  private switchToFallback(): void {
    this.workerFailed = true;
    this.terminateWorker();

    const toRetry = Array.from(this.pending.values()).filter(
      (entry) => entry.viaWorker,
    );
    for (const entry of toRetry) {
      this.dispatchFallback(entry);
    }
  }

  private dispatchFallback(entry: PendingEntry): void {
    entry.viaWorker = false;
    if (entry.fallbackTimer !== null) {
      clearTimeout(entry.fallbackTimer);
    }
    entry.fallbackTimer = setTimeout(() => {
      entry.fallbackTimer = null;
      if (!this.pending.has(entry.request.requestId)) {
        return;
      }
      this.detachEntry(entry);
      const board: Board = {
        size: entry.request.boardSize,
        cells: entry.request.cells.slice(),
      };
      let result: AiSearchResult | null = null;
      try {
        result = this.computeFallbackFn(board, {
          difficulty: entry.request.difficulty,
          ruleMode: entry.request.ruleMode,
          color: entry.request.color,
          timeBudgetMs: entry.request.timeBudgetMs,
          kind: entry.request.kind,
        });
      } catch {
        result = null;
      }
      this.finalizeEntry(entry, result);
    }, 0);
  }

  private cancelRequest(requestId: number, kind?: AiRequestKind): void {
    const entry = this.pending.get(requestId);
    if (!entry) return;
    if (kind && entry.kind !== kind) return;

    const wasViaWorker = entry.viaWorker;
    this.detachEntry(entry);
    this.finalizeEntry(entry, null);

    if (wasViaWorker) {
      // 同步深度搜尋期間 postMessage cancel 會排隊，直接 terminate 確保零殘留堵塞
      this.terminateWorker();
      const remainingWorkerEntries = Array.from(this.pending.values()).filter(
        (other) => other.viaWorker,
      );
      for (const other of remainingWorkerEntries) {
        this.detachEntry(other);
        this.finalizeEntry(other, null);
      }
    }
  }

  private detachEntry(entry: PendingEntry): void {
    this.pending.delete(entry.request.requestId);
    if (this.activeMoveRequestId === entry.request.requestId) {
      this.activeMoveRequestId = null;
    }
    if (this.activeHintRequestId === entry.request.requestId) {
      this.activeHintRequestId = null;
    }
  }

  private finalizeEntry(
    entry: PendingEntry,
    result: AiSearchResult | null,
  ): void {
    if (entry.fallbackTimer !== null) {
      clearTimeout(entry.fallbackTimer);
      entry.fallbackTimer = null;
    }
    if (entry.cleanupAbort) {
      entry.cleanupAbort();
      entry.cleanupAbort = null;
    }
    entry.resolve(result);
  }

  private terminateWorker(): void {
    if (!this.worker) return;
    const oldWorker = this.worker;
    this.worker = null;
    try {
      oldWorker.terminate();
    } catch {
      // 忽略終止例外
    }
  }
}

export const aiEngineClient: AiEngineClient = new AiEngineClient();
