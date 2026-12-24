import {
  COLOR_LABELS,
  DIFFICULTY_META,
  DIFFICULTY_ORDER,
  RULE_MODE_DESCRIPTIONS,
  RULE_MODE_LABELS,
  RULE_MODE_ORDER,
  SIDE_CHOICE_LABELS,
  SIDE_CHOICE_ORDER,
} from '../game/constants';
import type { GameController, GameSnapshot } from '../game/gameController';

export interface MainMenuProps {
  readonly snapshot: GameSnapshot;
  readonly controller: GameController;
}

/**
 * 暖色原木宣紙主選單：大按鈕繁體中文設計，支援續局卡片、難度／執色／規則設定與戰績統計。
 */
export function MainMenu({ snapshot, controller }: MainMenuProps) {
  const { difficulty, sideChoice, ruleMode, savedGame, stats, prefs } = snapshot;
  const isMuted = prefs.muted;

  const totalGames = DIFFICULTY_ORDER.reduce((sum, diff) => {
    const bucket = stats.byDifficulty[diff];
    return sum + bucket.wins + bucket.losses + bucket.draws;
  }, 0);

  return (
    <main className="app-shell--menu">
      <div className="menu-container">
        <header className="menu-header">
          <div className="menu-brand">
            <svg
              className="menu-crest"
              viewBox="0 0 64 64"
              role="img"
              aria-label="五子棋徽章"
            >
              <rect width="64" height="64" rx="12" fill="#7D562C" />
              <rect x="4" y="4" width="56" height="56" rx="9" fill="#E6BC74" />
              <g stroke="#3B2816" strokeWidth="1.9">
                <line x1="15" y1="16" x2="49" y2="16" />
                <line x1="15" y1="32" x2="49" y2="32" />
                <line x1="15" y1="48" x2="49" y2="48" />
                <line x1="16" y1="15" x2="16" y2="49" />
                <line x1="32" y1="15" x2="32" y2="49" />
                <line x1="48" y1="15" x2="48" y2="49" />
              </g>
              <circle cx="24" cy="24" r="9" fill="#1E2026" stroke="#0D0E12" strokeWidth="1.2" />
              <ellipse cx="21" cy="20.5" rx="2.6" ry="1.6" fill="rgba(255,255,255,0.28)" transform="rotate(-25 21 20.5)" />
              <circle cx="40" cy="40" r="9" fill="#FAF6EE" stroke="#9B8D78" strokeWidth="1.3" />
              <circle cx="37" cy="36.5" r="2.2" fill="#FFFFFF" />
            </svg>
            <div className="menu-title-wrap">
              <h1 className="menu-title">五子棋</h1>
              <p className="menu-subtitle">經典單人對戰</p>
            </div>
          </div>

          <button
            type="button"
            className={`menu-mute-btn${isMuted ? ' is-muted' : ''}`}
            data-testid="btn-mute"
            aria-pressed={isMuted}
            onClick={() => controller.toggleMute()}
          >
            {isMuted ? (
              <svg
                className="icon-svg"
                width="17"
                height="17"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M11 5L6 9H2v6h4l5 4V5z" />
                <path d="M23 9l-6 6" />
                <path d="M17 9l6 6" />
              </svg>
            ) : (
              <svg
                className="icon-svg"
                width="17"
                height="17"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M11 5L6 9H2v6h4l5 4V5z" />
                <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
                <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
              </svg>
            )}
            <span>{isMuted ? '已靜音' : '音效開'}</span>
          </button>
        </header>

        {savedGame && (
          <section
            className="continue-card"
            data-testid="continue-game-card"
            aria-label="繼續上次對局"
          >
            <div className="continue-card-top">
              <span className="continue-card-badge">未完成棋局</span>
              <h2 className="continue-card-title">繼續上次對局</h2>
              <div className="continue-card-meta">
                <span className="continue-meta-tag">
                  {DIFFICULTY_META[savedGame.difficulty].label} ·{' '}
                  {savedGame.boardSize}×{savedGame.boardSize}
                </span>
                <span className="continue-meta-tag">
                  {RULE_MODE_LABELS[savedGame.ruleMode]}
                </span>
                <span className="continue-meta-tag">
                  {COLOR_LABELS[savedGame.humanColor]}
                </span>
                <span className="continue-meta-tag">
                  已下 {savedGame.moves.length} 手
                </span>
              </div>
            </div>
            <button
              type="button"
              className="continue-btn btn-jade"
              data-testid="btn-continue"
              onClick={() => controller.resumeSavedGame()}
            >
              <span>繼續對局</span>
              <svg
                className="icon-svg"
                width="18"
                height="18"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.4"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M5 12h14" />
                <path d="M12 5l7 7-7 7" />
              </svg>
            </button>
          </section>
        )}

        <section className="menu-card" aria-label="開局設定">
          <div className="menu-section">
            <h2 className="menu-section-label">
              <span>選擇難度</span>
              <span className="menu-section-hint">依難度搭配棋盤大小</span>
            </h2>
            <div className="difficulty-grid" role="group" aria-label="難度">
              {DIFFICULTY_ORDER.map((id) => {
                const meta = DIFFICULTY_META[id];
                const isSelected = difficulty === id;
                return (
                  <button
                    key={id}
                    type="button"
                    className={`difficulty-btn${isSelected ? ' is-selected' : ''}`}
                    data-testid={`difficulty-${id}`}
                    aria-pressed={isSelected}
                    onClick={() => controller.selectMenuDifficulty(id)}
                  >
                    <span className="difficulty-row">
                      <span className="difficulty-name">{meta.label}</span>
                      <span className="difficulty-board">{meta.boardLabel}</span>
                    </span>
                    <span className="difficulty-sub">{meta.subtitle}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="menu-section">
            <h2 className="menu-section-label">
              <span>選擇先後手</span>
            </h2>
            <div className="side-grid" role="group" aria-label="先後手">
              {SIDE_CHOICE_ORDER.map((choice) => {
                const isSelected = sideChoice === choice;
                return (
                  <button
                    key={choice}
                    type="button"
                    className={`segment-btn${isSelected ? ' is-selected' : ''}`}
                    data-testid={`side-${choice}`}
                    aria-pressed={isSelected}
                    onClick={() => controller.selectMenuSide(choice)}
                  >
                    {choice === 'black' && (
                      <span
                        className="stone-chip-dot stone-chip-dot--black"
                        aria-hidden="true"
                      />
                    )}
                    {choice === 'white' && (
                      <span
                        className="stone-chip-dot stone-chip-dot--white"
                        aria-hidden="true"
                      />
                    )}
                    {choice === 'random' && (
                      <svg
                        className="icon-svg"
                        width="15"
                        height="15"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2.2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <path d="M16 3h5v5" />
                        <path d="M4 20L21 3" />
                        <path d="M21 16v5h-5" />
                        <path d="M15 15l6 6" />
                        <path d="M4 4l5 5" />
                      </svg>
                    )}
                    <span>{SIDE_CHOICE_LABELS[choice]}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="menu-section">
            <h2 className="menu-section-label">
              <span>規則模式</span>
            </h2>
            <div className="rule-grid" role="group" aria-label="規則模式">
              {RULE_MODE_ORDER.map((mode) => {
                const isSelected = ruleMode === mode;
                return (
                  <button
                    key={mode}
                    type="button"
                    className={`segment-btn${isSelected ? ' is-selected' : ''}`}
                    data-testid={`rule-${mode}`}
                    aria-pressed={isSelected}
                    onClick={() => controller.selectMenuRule(mode)}
                  >
                    <span>{RULE_MODE_LABELS[mode]}</span>
                  </button>
                );
              })}
            </div>
            <p className="rule-helper">{RULE_MODE_DESCRIPTIONS[ruleMode]}</p>
          </div>

          <button
            type="button"
            className="start-btn btn-primary"
            data-testid="btn-start"
            onClick={() => controller.startNewGame()}
          >
            <span>開始對局</span>
          </button>
        </section>

        <section
          className="stats-card"
          data-testid="stats-panel"
          aria-label="各難度對戰戰績"
        >
          <div className="stats-header">
            <div className="stats-title-group">
              <h2 className="stats-title">對戰戰績</h2>
              <span className="stats-total">累計 {totalGames} 局</span>
            </div>
            <button
              type="button"
              className="clear-stats-btn btn-subtle"
              data-testid="btn-clear-stats"
              disabled={totalGames === 0}
              onClick={() => controller.requestClearStats()}
            >
              清除戰績
            </button>
          </div>

          <table className="stats-table">
            <thead>
              <tr>
                <th>難度</th>
                <th>勝</th>
                <th>負</th>
                <th>和</th>
              </tr>
            </thead>
            <tbody>
              {DIFFICULTY_ORDER.map((id) => {
                const meta = DIFFICULTY_META[id];
                const bucket = stats.byDifficulty[id];
                return (
                  <tr key={id}>
                    <td>
                      <span className="stats-diff-label">{meta.label}</span>
                      <span className="stats-diff-size">{meta.boardLabel}</span>
                    </td>
                    <td className="stats-win">{bucket.wins}</td>
                    <td className="stats-loss">{bucket.losses}</td>
                    <td className="stats-draw">{bucket.draws}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </section>
      </div>
    </main>
  );
}
