import { COLOR_STONE_LABELS } from '../game/constants';
import type { GameController, GameSnapshot } from '../game/gameController';

export interface ResultOverlayProps {
  readonly snapshot: GameSnapshot;
  readonly controller: GameController;
  readonly isRetryGame: boolean;
}

function getResultCopy(snapshot: GameSnapshot): {
  readonly title: string;
  readonly detail: string;
  readonly badgeClass: string;
} {
  const { winner, humanColor, endReason, moves } = snapshot;
  const moveCount = moves.length;

  let title = '雙方平手';
  let badgeClass = 'result-badge result-badge--draw';
  if (winner !== null) {
    if (winner === humanColor) {
      title = '恭喜獲勝！';
      badgeClass = 'result-badge result-badge--win';
    } else {
      title = '電腦獲勝';
      badgeClass = 'result-badge result-badge--lose';
    }
  }

  let detail = `棋盤已滿，和局收場（共 ${moveCount} 手）`;
  if (endReason === 'no-legal-move') {
    detail = '黑棋無合法落點，和局收場';
  } else if (endReason === 'overline-white') {
    detail = `白棋長連勝（共 ${moveCount} 手）`;
  } else if (endReason === 'five' && winner !== null) {
    detail = `${COLOR_STONE_LABELS[winner]}五連勝（共 ${moveCount} 手）`;
  }

  return { title, detail, badgeClass };
}

/**
 * 勝負結果介面：支援居中結果面板與底部收合檢視列（方便欣賞五子發光連線）。
 */
export function ResultOverlay({
  snapshot,
  controller,
  isRetryGame,
}: ResultOverlayProps) {
  const { phase, canUndo } = snapshot;
  if (phase !== 'ended-panel' && phase !== 'ended-viewing') {
    return null;
  }

  const { title, detail, badgeClass } = getResultCopy(snapshot);
  const isHumanWin = snapshot.winner !== null && snapshot.winner === snapshot.humanColor;

  if (phase === 'ended-viewing') {
    return (
      <div
        className="result-viewing-bar"
        data-testid="result-viewing-bar"
        role="region"
        aria-label="對局結果檢視列"
      >
        <div className="viewing-summary">
          <span>{title}</span>
          <span>·</span>
          <span>{detail}</span>
          {isRetryGame && (
            <span className="viewing-retry-tag">不重複計績</span>
          )}
        </div>
        <div className="viewing-actions">
          <button
            type="button"
            className="viewing-btn btn-primary"
            data-testid="btn-play-again"
            onClick={() => controller.playAgain()}
          >
            再來一局
          </button>
          <button
            type="button"
            className="viewing-btn btn-subtle"
            data-testid="btn-retry-undo"
            disabled={!canUndo}
            onClick={() => controller.retryUndo()}
          >
            悔一步再試
          </button>
          <button
            type="button"
            className="viewing-btn btn-subtle"
            data-testid="btn-show-result"
            onClick={() => controller.showResultPanel()}
          >
            顯示結果
          </button>
          <button
            type="button"
            className="viewing-btn btn-subtle"
            data-testid="btn-menu"
            onClick={() => controller.returnToMenu()}
          >
            回主選單
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="modal-backdrop">
      <div
        className="modal-card result-card"
        data-testid="result-overlay"
        role="dialog"
        aria-modal="true"
        aria-labelledby="result-dialog-title"
      >
        <div className={badgeClass} aria-hidden="true">
          {snapshot.winner === null ? (
            <svg
              width="28"
              height="28"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M5 9h14" />
              <path d="M5 15h14" />
            </svg>
          ) : isHumanWin ? (
            <svg
              width="28"
              height="28"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M8 21h8" />
              <path d="M12 17v4" />
              <path d="M7 4h10v5a5 5 0 0 1-10 0V4z" />
              <path d="M17 5h3v2a3 3 0 0 1-3 3" />
              <path d="M7 5H4v2a3 3 0 0 0 3 3" />
            </svg>
          ) : (
            <svg
              width="28"
              height="28"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <circle cx="12" cy="12" r="9" />
              <path d="M9 10h.01" />
              <path d="M15 10h.01" />
              <path d="M8.5 15.5c1-1 2.2-1.5 3.5-1.5s2.5.5 3.5 1.5" />
            </svg>
          )}
        </div>

        <h2 id="result-dialog-title" className="result-title">
          {title}
        </h2>
        <p className="result-detail">{detail}</p>
        {isRetryGame && (
          <p className="result-retry-note">本次重試不重複累計戰績</p>
        )}

        <div className="result-actions">
          <button
            type="button"
            className="result-btn result-btn--full btn-primary"
            data-testid="btn-play-again"
            onClick={() => controller.playAgain()}
          >
            再來一局
          </button>
          <button
            type="button"
            className="result-btn btn-jade"
            data-testid="btn-retry-undo"
            disabled={!canUndo}
            onClick={() => controller.retryUndo()}
          >
            悔一步再試
          </button>
          <button
            type="button"
            className="result-btn btn-subtle"
            data-testid="btn-view-board"
            onClick={() => controller.viewBoard()}
          >
            檢視棋盤
          </button>
          <button
            type="button"
            className="result-btn result-btn--full btn-subtle"
            data-testid="btn-menu"
            onClick={() => controller.returnToMenu()}
          >
            回主選單
          </button>
        </div>
      </div>
    </div>
  );
}
