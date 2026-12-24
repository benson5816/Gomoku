import { computeBestMove } from './ai';
import type { AiRequest, AiResponse, Board } from './types';

interface WorkerScope {
  onmessage: ((event: { data: AiRequest }) => void) | null;
  postMessage(message: AiResponse): void;
}

const MAX_CANCELLED_IDS = 64;
const cancelledIds = new Set<number>();
let latestRequestId = 0;

function isValidRequestId(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function markCancelled(requestId: number): void {
  cancelledIds.delete(requestId);
  cancelledIds.add(requestId);
  while (cancelledIds.size > MAX_CANCELLED_IDS) {
    const oldest = cancelledIds.values().next().value;
    if (oldest === undefined) break;
    cancelledIds.delete(oldest);
  }
}

const workerScope = self as unknown as WorkerScope;

workerScope.onmessage = (event: { data: AiRequest }): void => {
  let rawRequestId: unknown;
  try {
    const msg: unknown = event?.data;
    if (msg === null || typeof msg !== 'object') {
      return;
    }

    const record = msg as Record<string, unknown>;
    rawRequestId = record.requestId;
    const msgType = record.type;

    if (msgType === 'cancel') {
      if (isValidRequestId(rawRequestId)) {
        markCancelled(rawRequestId);
      }
      return;
    }

    if (msgType !== 'compute') {
      return;
    }

    if (!isValidRequestId(rawRequestId)) {
      if (typeof rawRequestId === 'number') {
        workerScope.postMessage({
          type: 'error',
          requestId: rawRequestId,
          message: `Invalid requestId: ${String(rawRequestId)}`,
        });
      }
      return;
    }

    const requestId = rawRequestId;
    const boardSize = record.boardSize;
    if (boardSize !== 11 && boardSize !== 15) {
      throw new Error(`Invalid boardSize: ${String(boardSize)}`);
    }
    const color = record.color;
    if (color !== 'black' && color !== 'white') {
      throw new Error(`Invalid color: ${String(color)}`);
    }
    const ruleMode = record.ruleMode;
    if (ruleMode !== 'freestyle' && ruleMode !== 'renju') {
      throw new Error(`Invalid ruleMode: ${String(ruleMode)}`);
    }
    const difficulty = record.difficulty;
    if (
      difficulty !== 'beginner' &&
      difficulty !== 'easy' &&
      difficulty !== 'advanced' &&
      difficulty !== 'master'
    ) {
      throw new Error(`Invalid difficulty: ${String(difficulty)}`);
    }
    const kind = record.kind;
    if (kind !== 'move' && kind !== 'hint') {
      throw new Error(`Invalid kind: ${String(kind)}`);
    }
    const cells = record.cells;
    const expectedLen = boardSize * boardSize;
    if (!(cells instanceof Uint8Array) || cells.length !== expectedLen) {
      throw new Error(`Invalid board buffer length: expected ${expectedLen}`);
    }
    const timeBudgetMs = record.timeBudgetMs;
    if (
      timeBudgetMs !== undefined &&
      (typeof timeBudgetMs !== 'number' || !Number.isFinite(timeBudgetMs) || timeBudgetMs < 0)
    ) {
      throw new Error(`Invalid timeBudgetMs: ${String(timeBudgetMs)}`);
    }

    if (requestId > latestRequestId) {
      latestRequestId = requestId;
    }

    if (cancelledIds.has(requestId) || requestId < latestRequestId) {
      workerScope.postMessage({ type: 'cancelled', requestId });
      return;
    }

    const board: Board = { size: boardSize, cells };
    const result = computeBestMove(board, {
      difficulty,
      ruleMode,
      color,
      timeBudgetMs,
      kind,
    });

    if (cancelledIds.has(requestId)) {
      workerScope.postMessage({ type: 'cancelled', requestId });
      return;
    }

    workerScope.postMessage({
      type: 'result',
      requestId,
      kind,
      result,
    });
  } catch (err) {
    if (typeof rawRequestId === 'number') {
      workerScope.postMessage({
        type: 'error',
        requestId: rawRequestId,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }
};
