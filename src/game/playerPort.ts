import type {
  BoardSize,
  Color,
  Coord,
  Difficulty,
  Move,
  RuleMode,
} from '../engine/types';

export type PlayerPortKind =
  | 'human-local'
  | 'ai-worker'
  | 'human-pass-and-play'
  | 'online-socket';

export interface MoveRequestContext {
  readonly requestId: number;
  readonly gameEpoch: number;
  readonly boardSize: BoardSize;
  readonly cells?: Uint8Array;
  readonly color: Color;
  readonly ruleMode: RuleMode;
  readonly difficulty: Difficulty;
  readonly moves: readonly Move[];
  readonly timeBudgetMs?: number;
  readonly signal: AbortSignal;
}

export interface PortMoveResult {
  readonly requestId: number;
  readonly move: Coord | null;
  readonly elapsedMs?: number;
  readonly noLegalMoves?: boolean;
  readonly vcfFound?: boolean;
}

/**
 * 抽象對局行動來源介面，解耦人機對戰與未來擴充模式：
 * - `LocalPassAndPlay`（本機雙人輪流）：為黑／白兩方皆配置 `HumanLocalPort`
 *   （可關閉 AI 最短思考延遲，並調整悔棋為單步退手）。
 * - `OnlineSocketPort`（線上好友對戰）：實作 `requestMove` 等待遠端 WebSocket
 *   回傳 `{ gameId, expectedPly }` 對應落子，並於斷線或 `signal` 取消時回傳 `null`。
 */
export interface PlayerPort {
  readonly id: string;
  readonly kind: PlayerPortKind;
  readonly label: string;
  requestMove(ctx: MoveRequestContext): Promise<PortMoveResult | null>;
  cancel(requestId?: number): void;
  dispose(): void;
}

export interface HintProvider {
  requestHint(ctx: MoveRequestContext): Promise<Coord | null>;
  cancelHint(requestId?: number): void;
}
