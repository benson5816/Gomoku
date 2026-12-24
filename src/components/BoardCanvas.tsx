import { useCallback, useEffect, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { CELL_EMPTY } from '../engine/types';
import type { Coord } from '../engine/types';
import {
  getBoardMetrics,
  hitTestBoard,
  renderBoard,
  renderLoupe,
} from '../game/boardRenderer';
import type { BoardRenderState, CanvasPoint } from '../game/boardRenderer';
import {
  DRAG_THRESHOLD_PX,
  HOLD_DELAY_MS,
  LOUPE_MAX_DIAMETER,
  LOUPE_MIN_DIAMETER,
  LOUPE_OFFSET_Y,
  LOUPE_ZOOM,
} from '../game/constants';
import type { GameController, GameSnapshot } from '../game/gameController';
import { soundManager } from '../game/sound';

export interface BoardCanvasProps {
  readonly snapshot: GameSnapshot;
  readonly controller: GameController;
  readonly boardPx: number;
}

type LoupePlacement = 'above' | 'below';

interface LoupeViewState {
  readonly visible: boolean;
  readonly placement: LoupePlacement;
  readonly left: number;
  readonly top: number;
}

interface PointerSession {
  readonly pointerId: number;
  readonly startX: number;
  readonly startY: number;
  lastX: number;
  lastY: number;
  loupeActive: boolean;
}

function clamp(value: number, min: number, max: number): number {
  if (max < min) return min;
  return Math.min(Math.max(value, min), max);
}

function getDevicePixelRatio(): number {
  if (typeof window === 'undefined') return 1;
  const raw = window.devicePixelRatio || 1;
  return Math.min(Math.max(raw, 1), 3);
}

function computeLoupeDiameter(boardPx: number): number {
  return Math.min(
    LOUPE_MAX_DIAMETER,
    Math.max(LOUPE_MIN_DIAMETER, Math.round(boardPx * 0.33)),
  );
}

function buildRenderState(
  snapshot: GameSnapshot,
  hoverCell: Coord | null,
  pulsePhase: number | undefined,
): BoardRenderState {
  const isInteractive =
    snapshot.phase === 'playing' && snapshot.nextColor === snapshot.humanColor;
  return {
    boardSize: snapshot.boardSize,
    boardCells: snapshot.boardCells,
    moves: snapshot.moves,
    showMoveNumbers: snapshot.prefs.showMoveNumbers,
    winLine: snapshot.winLine,
    hintMove: snapshot.hintMove,
    hoverCell,
    humanColor: snapshot.humanColor,
    isInteractive,
    pulsePhase,
  };
}

function isSameCoord(a: Coord | null, b: Coord | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.row === b.row && a.col === b.col;
}

/**
 * 棋盤 Canvas 與約 2.1× 圓形觸控放大鏡準星：
 * - 共用 `boardRenderer` 繪製主盤與放大鏡，絕不預先標示專業禁手。
 * - 輕點直接落子；按住 >130ms 或拖曳 >6px 浮現放大鏡並平滑跟隨，靠頂端自動改至下方避讓。
 */
export function BoardCanvas({
  snapshot,
  controller,
  boardPx,
}: BoardCanvasProps) {
  const boardCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const loupeCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const sessionRef = useRef<PointerSession | null>(null);
  const holdTimerRef = useRef<number | null>(null);
  const loupeRafRef = useRef<number | null>(null);
  const hoverCellRef = useRef<Coord | null>(null);
  const pulsePhaseRef = useRef<number | undefined>(undefined);

  const snapshotRef = useRef<GameSnapshot>(snapshot);
  const boardPxRef = useRef<number>(boardPx);
  const loupeDiameter = computeLoupeDiameter(boardPx);
  const loupeDiameterRef = useRef<number>(loupeDiameter);

  snapshotRef.current = snapshot;
  boardPxRef.current = boardPx;
  loupeDiameterRef.current = loupeDiameter;

  const isInteractive =
    snapshot.phase === 'playing' && snapshot.nextColor === snapshot.humanColor;

  const [loupeView, setLoupeView] = useState<LoupeViewState>({
    visible: false,
    placement: 'above',
    left: 0,
    top: 0,
  });

  const [reducedMotion, setReducedMotion] = useState<boolean>(() => {
    if (
      typeof window === 'undefined' ||
      typeof window.matchMedia !== 'function'
    ) {
      return false;
    }
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  });

  useEffect(() => {
    if (
      typeof window === 'undefined' ||
      typeof window.matchMedia !== 'function'
    ) {
      return;
    }
    const mql = window.matchMedia('(prefers-reduced-motion: reduce)');
    const handleChange = (event: MediaQueryListEvent) => {
      setReducedMotion(event.matches);
    };
    setReducedMotion(mql.matches);
    if (typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', handleChange);
      return () => mql.removeEventListener('change', handleChange);
    }
    return undefined;
  }, []);

  const drawMainBoard = useCallback((pulsePhase?: number) => {
    const canvas = boardCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const px = boardPxRef.current;
    const dpr = getDevicePixelRatio();
    const targetW = Math.max(1, Math.round(px * dpr));
    const targetH = Math.max(1, Math.round(px * dpr));
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const snap = snapshotRef.current;
    const metrics = getBoardMetrics(snap.boardSize, px);
    const state = buildRenderState(snap, hoverCellRef.current, pulsePhase);
    renderBoard(ctx, state, metrics, dpr);
  }, []);

  const clientToBoardPoint = useCallback(
    (clientX: number, clientY: number): CanvasPoint | null => {
      const canvas = boardCanvasRef.current;
      if (!canvas) return null;
      const rect = canvas.getBoundingClientRect();
      const px = boardPxRef.current;
      const scaleX = rect.width > 0 ? px / rect.width : 1;
      const scaleY = rect.height > 0 ? px / rect.height : 1;
      return {
        x: (clientX - rect.left) * scaleX,
        y: (clientY - rect.top) * scaleY,
      };
    },
    [],
  );

  const renderLoupeAt = useCallback(
    (clientX: number, clientY: number) => {
      const loupeCanvas = loupeCanvasRef.current;
      if (!loupeCanvas) return;
      const boardPoint = clientToBoardPoint(clientX, clientY);
      if (!boardPoint) return;

      const snap = snapshotRef.current;
      const px = boardPxRef.current;
      const diameter = loupeDiameterRef.current;
      const radius = diameter / 2;
      const dpr = getDevicePixelRatio();

      const targetW = Math.max(1, Math.round(diameter * dpr));
      const targetH = Math.max(1, Math.round(diameter * dpr));
      if (loupeCanvas.width !== targetW || loupeCanvas.height !== targetH) {
        loupeCanvas.width = targetW;
        loupeCanvas.height = targetH;
      }

      const loupeCtx = loupeCanvas.getContext('2d');
      if (!loupeCtx) return;

      const metrics = getBoardMetrics(snap.boardSize, px);
      const targetCell = hitTestBoard(
        boardPoint.x,
        boardPoint.y,
        snap.boardSize,
        px,
      );

      loupeCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const renderState = buildRenderState(
        snap,
        null,
        pulsePhaseRef.current,
      );
      renderLoupe(
        loupeCtx,
        renderState,
        metrics,
        boardPoint,
        diameter,
        LOUPE_ZOOM,
        targetCell,
        dpr,
      );

      // 靠近棋盤頂端 1–2 列或接近視窗上緣時自動翻轉顯示於手指下方（E5）
      const shouldFlipBelow =
        (targetCell !== null && targetCell.row <= 1) ||
        boardPoint.y - LOUPE_OFFSET_Y - radius < 0 ||
        clientY - LOUPE_OFFSET_Y - radius < 8;

      const placement: LoupePlacement = shouldFlipBelow ? 'below' : 'above';
      const rawCy = shouldFlipBelow
        ? clientY + LOUPE_OFFSET_Y
        : clientY - LOUPE_OFFSET_Y;

      const vw =
        typeof window !== 'undefined' ? window.innerWidth : px;
      const vh =
        typeof window !== 'undefined' ? window.innerHeight : px;

      const cx = clamp(clientX, radius + 8, vw - radius - 8);
      const cy = clamp(rawCy, radius + 8, vh - radius - 8);
      const left = Math.round(cx - radius);
      const top = Math.round(cy - radius);

      setLoupeView((prev) => {
        if (
          prev.visible &&
          prev.placement === placement &&
          prev.left === left &&
          prev.top === top
        ) {
          return prev;
        }
        return { visible: true, placement, left, top };
      });
    },
    [clientToBoardPoint],
  );

  const clearHoldTimer = useCallback(() => {
    if (holdTimerRef.current !== null) {
      window.clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
  }, []);

  const cancelLoupeRaf = useCallback(() => {
    if (loupeRafRef.current !== null) {
      window.cancelAnimationFrame(loupeRafRef.current);
      loupeRafRef.current = null;
    }
  }, []);

  const scheduleLoupeRender = useCallback(() => {
    if (loupeRafRef.current !== null) return;
    loupeRafRef.current = window.requestAnimationFrame(() => {
      loupeRafRef.current = null;
      const session = sessionRef.current;
      if (!session || !session.loupeActive) return;
      renderLoupeAt(session.lastX, session.lastY);
    });
  }, [renderLoupeAt]);

  const releaseCaptureSafe = useCallback((pointerId: number) => {
    const canvas = boardCanvasRef.current;
    if (!canvas) return;
    try {
      if (canvas.hasPointerCapture(pointerId)) {
        canvas.releasePointerCapture(pointerId);
      }
    } catch {
      // 合成事件可能未建立 capture，靜默忽略
    }
  }, []);

  const resetPointerSession = useCallback(() => {
    clearHoldTimer();
    cancelLoupeRaf();
    const active = sessionRef.current;
    sessionRef.current = null;
    if (active) {
      releaseCaptureSafe(active.pointerId);
    }
    setLoupeView((prev) =>
      prev.visible ? { ...prev, visible: false } : prev,
    );
  }, [cancelLoupeRaf, clearHoldTimer, releaseCaptureSafe]);

  // 狀態變動或尺寸變更時重繪主棋盤
  useEffect(() => {
    if (!isInteractive && hoverCellRef.current !== null) {
      hoverCellRef.current = null;
    }
    drawMainBoard(pulsePhaseRef.current);
  }, [snapshot, boardPx, isInteractive, drawMainBoard]);

  // 失去互動資格時立即取消未完成的觸控／放大鏡
  useEffect(() => {
    if (!isInteractive) {
      resetPointerSession();
    }
  }, [isInteractive, resetPointerSession]);

  // 卸載時清理計時器與 rAF
  useEffect(() => {
    return () => {
      clearHoldTimer();
      cancelLoupeRaf();
      sessionRef.current = null;
    };
  }, [cancelLoupeRaf, clearHoldTimer]);

  // 僅在有勝負連線或 AI 提示且未啟用減少動態時啟動脈動動畫
  const shouldAnimate =
    (snapshot.winLine !== null || snapshot.hintMove !== null) && !reducedMotion;

  useEffect(() => {
    if (!shouldAnimate) {
      pulsePhaseRef.current = undefined;
      drawMainBoard(undefined);
      return;
    }

    let rafId = 0;
    const startTime = performance.now();

    const tick = (now: number) => {
      const elapsedSec = (now - startTime) / 1000;
      const phase = elapsedSec * Math.PI * 1.45;
      pulsePhaseRef.current = phase;
      drawMainBoard(phase);
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, [shouldAnimate, drawMainBoard]);

  const handlePointerDown = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    soundManager.unlock();

    if (!isInteractive) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    if (sessionRef.current !== null) return;

    event.preventDefault();
    const canvas = event.currentTarget;
    try {
      canvas.setPointerCapture(event.pointerId);
    } catch {
      // 合成 PointerEvent 於 headless 環境可能拋出例外，安全降級
    }

    if (hoverCellRef.current !== null) {
      hoverCellRef.current = null;
      drawMainBoard(pulsePhaseRef.current);
    }

    const session: PointerSession = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      lastX: event.clientX,
      lastY: event.clientY,
      loupeActive: false,
    };
    sessionRef.current = session;

    clearHoldTimer();
    holdTimerRef.current = window.setTimeout(() => {
      holdTimerRef.current = null;
      const current = sessionRef.current;
      if (!current || current.pointerId !== session.pointerId) return;
      current.loupeActive = true;
      renderLoupeAt(current.lastX, current.lastY);
    }, HOLD_DELAY_MS);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const session = sessionRef.current;
    if (!session) {
      // 桌面滑鼠懸停預覽子
      if (event.pointerType === 'mouse' && isInteractive) {
        const pt = clientToBoardPoint(event.clientX, event.clientY);
        const nextHover = pt
          ? hitTestBoard(pt.x, pt.y, snapshot.boardSize, boardPx)
          : null;
        if (!isSameCoord(hoverCellRef.current, nextHover)) {
          hoverCellRef.current = nextHover;
          drawMainBoard(pulsePhaseRef.current);
        }
      }
      return;
    }

    if (event.pointerId !== session.pointerId) return;

    session.lastX = event.clientX;
    session.lastY = event.clientY;

    if (!session.loupeActive) {
      const dist = Math.hypot(
        event.clientX - session.startX,
        event.clientY - session.startY,
      );
      if (dist > DRAG_THRESHOLD_PX) {
        clearHoldTimer();
        session.loupeActive = true;
        renderLoupeAt(event.clientX, event.clientY);
        return;
      }
      return;
    }

    scheduleLoupeRender();
  };

  const handlePointerUp = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const session = sessionRef.current;
    if (!session || event.pointerId !== session.pointerId) return;

    const releaseX = event.clientX;
    const releaseY = event.clientY;
    resetPointerSession();

    const snap = snapshotRef.current;
    if (snap.phase !== 'playing' || snap.nextColor !== snap.humanColor) {
      return;
    }

    const pt = clientToBoardPoint(releaseX, releaseY);
    if (!pt) return;
    const targetCell = hitTestBoard(pt.x, pt.y, snap.boardSize, boardPxRef.current);
    if (targetCell === null) return;

    const idx = targetCell.row * snap.boardSize + targetCell.col;
    if (snap.boardCells[idx] !== CELL_EMPTY) {
      return;
    }

    // 音效與禁手提示皆由 controller 內部統一處理，此處不重複播放
    controller.attemptHumanMove(targetCell);
  };

  const handlePointerCancel = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const session = sessionRef.current;
    if (!session || event.pointerId !== session.pointerId) return;
    resetPointerSession();
  };

  const handleLostPointerCapture = (
    event: ReactPointerEvent<HTMLCanvasElement>,
  ) => {
    const session = sessionRef.current;
    if (!session || event.pointerId !== session.pointerId) return;
    resetPointerSession();
  };

  const handlePointerLeave = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (event.pointerType === 'mouse' && hoverCellRef.current !== null) {
      hoverCellRef.current = null;
      drawMainBoard(pulsePhaseRef.current);
    }
  };

  return (
    <>
      <canvas
        ref={boardCanvasRef}
        className={`board-canvas${isInteractive ? '' : ' is-disabled'}`}
        data-testid="board-canvas"
        style={{ width: `${boardPx}px`, height: `${boardPx}px` }}
        aria-label={`五子棋棋盤 ${snapshot.boardSize} 乘 ${snapshot.boardSize}`}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
        onLostPointerCapture={handleLostPointerCapture}
        onPointerLeave={handlePointerLeave}
        onContextMenu={(e) => e.preventDefault()}
      />
      <canvas
        ref={loupeCanvasRef}
        className="touch-loupe"
        data-testid="touch-loupe"
        data-placement={loupeView.placement}
        aria-hidden="true"
        style={{
          display: loupeView.visible ? 'block' : 'none',
          width: `${loupeDiameter}px`,
          height: `${loupeDiameter}px`,
          left: `${loupeView.left}px`,
          top: `${loupeView.top}px`,
        }}
      />
    </>
  );
}
