import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { DIFFICULTY_META, RULE_MODE_LABELS } from '../game/constants';
import type { GameController, GameSnapshot } from '../game/gameController';
import { ActionBar } from './ActionBar';
import { BoardCanvas } from './BoardCanvas';
import { ForbiddenToast } from './ForbiddenToast';
import { ResultOverlay } from './ResultOverlay';
import { StatusBar } from './StatusBar';

export interface GameScreenProps {
  readonly snapshot: GameSnapshot;
  readonly controller: GameController;
}

const MIN_BOARD_PX = 220;
const MAX_BOARD_PX = 680;

function getFallbackBoardPx(): number {
  if (typeof window === 'undefined') return 360;
  const w = window.innerWidth;
  const isTablet = w >= 640;
  const sidePad = isTablet ? 48 : 12;
  const frameOverhead = isTablet ? 16 : 12;
  const reservedH = isTablet ? 64 + 76 + 84 + 32 : 56 + 68 + 76 + 16;
  const availW = w - sidePad - frameOverhead;
  const availH = window.innerHeight - reservedH - frameOverhead;
  return Math.max(MIN_BOARD_PX, Math.min(MAX_BOARD_PX, Math.floor(Math.min(availW, availH))));
}

/**
 * 單頁滿版 `100dvh` 對局畫面：依可用寬高動態計算正方形棋盤尺寸，確保零捲動、無裁切。
 */
export function GameScreen({ snapshot, controller }: GameScreenProps) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const frameRef = useRef<HTMLDivElement | null>(null);
  const [boardPx, setBoardPx] = useState<number>(getFallbackBoardPx);

  // 追蹤本局是否經由「悔一步再試」重啟（包含重整後續局），避免首次結束誤顯示不重複提示
  const [isRetryGame, setIsRetryGame] = useState<boolean>(
    () =>
      snapshot.phase !== 'ended-panel' &&
      snapshot.phase !== 'ended-viewing' &&
      snapshot.statsRecorded,
  );

  useEffect(() => {
    if (snapshot.phase === 'playing' || snapshot.phase === 'ai-thinking') {
      setIsRetryGame(snapshot.statsRecorded);
    } else if (snapshot.phase === 'menu') {
      setIsRetryGame(false);
    }
  }, [snapshot.phase, snapshot.gameId, snapshot.statsRecorded]);

  useLayoutEffect(() => {
    const stageEl = stageRef.current;
    if (!stageEl) return;

    const measure = () => {
      const stageStyle = window.getComputedStyle(stageEl);
      const padX =
        (parseFloat(stageStyle.paddingLeft) || 0) +
        (parseFloat(stageStyle.paddingRight) || 0);
      const padY =
        (parseFloat(stageStyle.paddingTop) || 0) +
        (parseFloat(stageStyle.paddingBottom) || 0);
      const innerW = stageEl.clientWidth - padX;
      const innerH = stageEl.clientHeight - padY;

      let frameX = 12;
      let frameY = 12;
      const frameEl = frameRef.current;
      if (frameEl) {
        const fs = window.getComputedStyle(frameEl);
        frameX =
          (parseFloat(fs.paddingLeft) || 0) +
          (parseFloat(fs.paddingRight) || 0) +
          (parseFloat(fs.borderLeftWidth) || 0) +
          (parseFloat(fs.borderRightWidth) || 0);
        frameY =
          (parseFloat(fs.paddingTop) || 0) +
          (parseFloat(fs.paddingBottom) || 0) +
          (parseFloat(fs.borderTopWidth) || 0) +
          (parseFloat(fs.borderBottomWidth) || 0);
      }

      const maxSquare = Math.floor(Math.min(innerW - frameX, innerH - frameY));
      const clamped = Math.max(MIN_BOARD_PX, Math.min(MAX_BOARD_PX, maxSquare));
      setBoardPx((prev) => (prev === clamped ? prev : clamped));
    };

    measure();

    if (typeof ResizeObserver === 'function') {
      const observer = new ResizeObserver(() => {
        measure();
      });
      observer.observe(stageEl);
      return () => observer.disconnect();
    }

    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, []);

  const diffMeta = DIFFICULTY_META[snapshot.difficulty];
  const isMuted = snapshot.prefs.muted;
  const isRenju = snapshot.ruleMode === 'renju';

  return (
    <main className="app-shell--game" data-testid="game-screen">
      <header className="game-topbar" data-testid="game-topbar">
        <button
          type="button"
          className="topbar-btn"
          data-testid="btn-menu"
          onClick={() => controller.returnToMenu()}
        >
          <svg
            className="icon-svg"
            width="15"
            height="15"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M15 18l-6-6 6-6" />
          </svg>
          <span>回主選單</span>
        </button>

        <div className="topbar-pill">
          <span className="topbar-pill-main">
            {diffMeta.label} · {snapshot.boardSize}×{snapshot.boardSize}
          </span>
          <span
            className={`topbar-pill-sub${isRenju ? ' is-renju' : ''}`}
          >
            {RULE_MODE_LABELS[snapshot.ruleMode]}
          </span>
        </div>

        <button
          type="button"
          className={`topbar-btn${isMuted ? ' is-muted' : ''}`}
          data-testid="btn-mute"
          aria-pressed={isMuted}
          onClick={() => controller.toggleMute()}
        >
          {isMuted ? (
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
              <path d="M11 5L6 9H2v6h4l5 4V5z" />
              <path d="M23 9l-6 6" />
              <path d="M17 9l6 6" />
            </svg>
          ) : (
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
              <path d="M11 5L6 9H2v6h4l5 4V5z" />
              <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
              <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
            </svg>
          )}
          <span>{isMuted ? '已靜音' : '音效開'}</span>
        </button>
      </header>

      <StatusBar snapshot={snapshot} />

      <div ref={stageRef} className="board-stage">
        <div ref={frameRef} className="board-frame">
          <BoardCanvas
            snapshot={snapshot}
            controller={controller}
            boardPx={boardPx}
          />
        </div>
      </div>

      <ActionBar snapshot={snapshot} controller={controller} />

      <ForbiddenToast toast={snapshot.forbiddenToast} />

      {snapshot.infoToast && (
        <div
          key={snapshot.infoToast.id}
          className="info-toast"
          data-testid="info-toast"
          role="status"
          aria-live="polite"
        >
          {snapshot.infoToast.text}
        </div>
      )}

      {(snapshot.phase === 'ended-panel' ||
        snapshot.phase === 'ended-viewing') && (
        <ResultOverlay
          snapshot={snapshot}
          controller={controller}
          isRetryGame={isRetryGame}
        />
      )}
    </main>
  );
}
