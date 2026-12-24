import type { GameController, GameSnapshot } from '../game/gameController';

export interface ActionBarProps {
  readonly snapshot: GameSnapshot;
  readonly controller: GameController;
}

/**
 * 底部 4 等寬操作列：每顆按鈕皆包含圖示與明確繁體中文文字（禁止純圖示按鈕）。
 */
export function ActionBar({ snapshot, controller }: ActionBarProps) {
  const { phase, canUndo, hintLoading, prefs } = snapshot;
  const showNumbers = prefs.showMoveNumbers;

  const undoDisabled = !canUndo;
  const hintDisabled = phase !== 'playing' || hintLoading;
  const restartDisabled = phase === 'menu';

  return (
    <nav
      className="game-actions"
      data-testid="action-bar"
      aria-label="對局操作"
    >
      <div className="action-grid">
        <button
          type="button"
          className="action-btn"
          data-testid="btn-undo"
          disabled={undoDisabled}
          onClick={() => controller.undo()}
        >
          <svg
            className="icon-svg"
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M9 14L4 9l5-5" />
            <path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" />
          </svg>
          <span className="action-btn-label">悔棋</span>
        </button>

        <button
          type="button"
          className="action-btn"
          data-testid="btn-hint"
          disabled={hintDisabled}
          onClick={() => controller.requestHint()}
        >
          <svg
            className="icon-svg"
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M9 18h6" />
            <path d="M10 22h4" />
            <path d="M12 2a7 7 0 0 0-4 12.7c.6.5 1 1.3 1 2.1V17h6v-.2c0-.8.4-1.6 1-2.1A7 7 0 0 0 12 2z" />
          </svg>
          <span className="action-btn-label">
            {hintLoading ? '計算中…' : '提示'}
          </span>
        </button>

        <button
          type="button"
          className={`action-btn${showNumbers ? ' is-active' : ''}`}
          data-testid="btn-numbers"
          aria-pressed={showNumbers}
          onClick={() => controller.toggleMoveNumbers()}
        >
          <svg
            className="icon-svg"
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <circle cx="12" cy="12" r="9" />
            <path d="M10.5 9l2-1.5V16" />
            <path d="M10 16h5" />
          </svg>
          <span className="action-btn-label">
            {showNumbers ? '隱藏手數' : '顯示手數'}
          </span>
        </button>

        <button
          type="button"
          className="action-btn"
          data-testid="btn-restart"
          disabled={restartDisabled}
          onClick={() => controller.requestRestart()}
        >
          <svg
            className="icon-svg"
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M21 12a9 9 0 1 1-2.6-6.36L21 8" />
            <path d="M21 3v5h-5" />
          </svg>
          <span className="action-btn-label">重來</span>
        </button>
      </div>
    </nav>
  );
}
