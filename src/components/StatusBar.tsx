import { COLOR_LABELS } from '../game/constants';
import type { GameSnapshot } from '../game/gameController';

export interface StatusBarProps {
  readonly snapshot: GameSnapshot;
}

/**
 * 固定高度對局狀態列：顯示雙方執色、手數與回合狀態，避免切換思考狀態時版面跳動。
 */
export function StatusBar({ snapshot }: StatusBarProps) {
  const { phase, humanColor, nextColor, moves } = snapshot;
  const aiColor = humanColor === 'black' ? 'white' : 'black';
  const isPlayingOrThinking = phase === 'playing' || phase === 'ai-thinking';
  const isHumanTurn = phase === 'playing' && nextColor === humanColor;
  const isAiTurn = phase === 'ai-thinking';

  let bannerClass = 'turn-banner';
  let bannerText = '輪到你落子';
  if (phase === 'ai-thinking') {
    bannerClass = 'turn-banner is-thinking';
    bannerText = '電腦思考中…';
  } else if (phase === 'playing') {
    bannerClass = 'turn-banner is-human';
    bannerText = '輪到你落子';
  } else if (phase === 'ended-viewing') {
    bannerClass = 'turn-banner is-ended';
    bannerText = '遊戲結束（檢視棋盤中）';
  } else {
    bannerClass = 'turn-banner is-ended';
    bannerText = '遊戲結束';
  }

  return (
    <section
      className="game-status"
      data-testid="status-bar"
      aria-label="對局狀態"
    >
      <div className="status-players">
        <span
          className={`player-chip${isPlayingOrThinking && isHumanTurn ? ' is-active' : ''}`}
        >
          <span
            className={`stone-chip-dot stone-chip-dot--${humanColor}`}
            aria-hidden="true"
          />
          <span>你：{COLOR_LABELS[humanColor]}</span>
        </span>

        <span className="move-counter">第 {moves.length} 手</span>

        <span
          className={`player-chip${isPlayingOrThinking && isAiTurn ? ' is-active' : ''}`}
        >
          <span
            className={`stone-chip-dot stone-chip-dot--${aiColor}`}
            aria-hidden="true"
          />
          <span>電腦：{COLOR_LABELS[aiColor]}</span>
        </span>
      </div>

      <div className={bannerClass} aria-live="polite">
        <span>{bannerText}</span>
        {phase === 'ai-thinking' && (
          <span className="thinking-dots" aria-hidden="true">
            <span className="thinking-dot" />
            <span className="thinking-dot" />
            <span className="thinking-dot" />
          </span>
        )}
      </div>
    </section>
  );
}
