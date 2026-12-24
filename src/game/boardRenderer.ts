import { CELL_BLACK, CELL_EMPTY, CELL_WHITE } from '../engine/types';
import type {
  BoardSize,
  Color,
  Coord,
  FiveLine,
  Move,
} from '../engine/types';
import {
  BOARD_COL_LABELS,
  BOARD_HIT_MARGIN_FACTOR,
  HOSHI_COORDS,
} from './constants';

export interface BoardMetrics {
  readonly boardSize: BoardSize;
  readonly boardPx: number;
  readonly padding: number;
  readonly cellSize: number;
  readonly stoneRadius: number;
  readonly hitMargin: number;
}

export interface BoardRenderState {
  readonly boardSize: BoardSize;
  readonly boardCells: Uint8Array;
  readonly moves: readonly Move[];
  readonly showMoveNumbers: boolean;
  readonly winLine: FiveLine | null;
  readonly hintMove: Coord | null;
  readonly hoverCell: Coord | null;
  readonly humanColor: Color;
  readonly isInteractive: boolean;
  readonly pulsePhase?: number;
}

export interface CanvasPoint {
  readonly x: number;
  readonly y: number;
}

const MAX_CACHE_ENTRIES = 4;
const woodBaseCache = new Map<string, HTMLCanvasElement>();

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function resolveDpr(explicitDpr?: number): number {
  if (explicitDpr !== undefined && Number.isFinite(explicitDpr) && explicitDpr > 0) {
    return Math.min(explicitDpr, 3);
  }
  if (typeof window !== 'undefined' && typeof window.devicePixelRatio === 'number') {
    return Math.min(Math.max(window.devicePixelRatio, 1), 3);
  }
  return 1;
}

export function getBoardMetrics(
  boardSize: BoardSize,
  boardPx: number,
): BoardMetrics {
  const safePx = Math.max(120, boardPx);
  const padding = Math.max(
    boardSize === 11 ? 22 : 20,
    Math.round(safePx * (boardSize === 11 ? 0.075 : 0.062)),
  );
  const cellSize = (safePx - 2 * padding) / (boardSize - 1);
  const stoneRadius = cellSize * 0.455;
  const hitMargin = cellSize * BOARD_HIT_MARGIN_FACTOR;
  return {
    boardSize,
    boardPx: safePx,
    padding,
    cellSize,
    stoneRadius,
    hitMargin,
  };
}

export function cellToCanvasPoint(
  metrics: BoardMetrics,
  coord: Coord,
): CanvasPoint {
  return {
    x: metrics.padding + coord.col * metrics.cellSize,
    y: metrics.padding + coord.row * metrics.cellSize,
  };
}

export function hitTestBoard(
  x: number,
  y: number,
  boardSize: BoardSize,
  boardPx: number,
): Coord | null {
  const metrics = getBoardMetrics(boardSize, boardPx);
  const minBound = metrics.padding - metrics.hitMargin;
  const maxBound = metrics.boardPx - metrics.padding + metrics.hitMargin;
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    x < minBound ||
    x > maxBound ||
    y < minBound ||
    y > maxBound
  ) {
    return null;
  }
  const rawCol = Math.round((x - metrics.padding) / metrics.cellSize);
  const rawRow = Math.round((y - metrics.padding) / metrics.cellSize);
  const col = Math.max(0, Math.min(boardSize - 1, rawCol)) || 0;
  const row = Math.max(0, Math.min(boardSize - 1, rawRow)) || 0;
  return { row, col };
}

function paintWoodAndGrid(
  ctx: CanvasRenderingContext2D,
  metrics: BoardMetrics,
): void {
  const { boardSize, boardPx, padding, cellSize } = metrics;

  // 1. 榧木暖色斜向底色漸層
  const grad = ctx.createLinearGradient(0, 0, boardPx, boardPx);
  grad.addColorStop(0, '#EDD093');
  grad.addColorStop(0.52, '#E2B56C');
  grad.addColorStop(1, '#D49C4D');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, boardPx, boardPx);

  // 2. 固定種子程序化木紋纖維（確保主盤與放大鏡紋理完全一致）
  const rng = mulberry32(boardSize === 11 ? 0x4b415931 : 0x4b415935);
  const fiberCount = 56;
  ctx.save();
  ctx.lineCap = 'round';
  for (let i = 0; i < fiberCount; i++) {
    const baseX = (i / (fiberCount - 1)) * boardPx + (rng() - 0.5) * (boardPx / 32);
    const waveAmp = 4 + rng() * 14;
    const midY1 = boardPx * (0.25 + rng() * 0.15);
    const midY2 = boardPx * (0.65 + rng() * 0.15);
    const isLight = rng() < 0.34;
    ctx.strokeStyle = isLight
      ? `rgba(255, 240, 200, ${(0.06 + rng() * 0.04).toFixed(3)})`
      : `rgba(128, 78, 28, ${(0.04 + rng() * 0.07).toFixed(3)})`;
    ctx.lineWidth = 0.8 + rng() * 2.2;
    ctx.beginPath();
    ctx.moveTo(baseX + (rng() - 0.5) * 8, -4);
    ctx.bezierCurveTo(
      baseX + (rng() - 0.5) * waveAmp * 2,
      midY1,
      baseX + (rng() - 0.5) * waveAmp * 2,
      midY2,
      baseX + (rng() - 0.5) * 10,
      boardPx + 4,
    );
    ctx.stroke();
  }
  ctx.restore();

  // 3. 棋盤四邊細微暗角，增添厚實木質感
  const vignette = ctx.createRadialGradient(
    boardPx / 2,
    boardPx / 2,
    boardPx * 0.34,
    boardPx / 2,
    boardPx / 2,
    boardPx * 0.72,
  );
  vignette.addColorStop(0, 'rgba(255, 244, 214, 0.06)');
  vignette.addColorStop(1, 'rgba(92, 56, 20, 0.14)');
  ctx.fillStyle = vignette;
  ctx.fillRect(0, 0, boardPx, boardPx);

  // 4. 格線（對齊 +0.5 像素消除模糊）
  const firstPos = padding;
  const lastPos = padding + (boardSize - 1) * cellSize;
  const snap = (v: number): number => Math.round(v) + 0.5;
  ctx.strokeStyle = '#3B2816';
  for (let i = 0; i < boardSize; i++) {
    const isOuter = i === 0 || i === boardSize - 1;
    ctx.lineWidth = isOuter ? 1.8 : 1.05;
    const pos = snap(padding + i * cellSize);

    ctx.beginPath();
    ctx.moveTo(snap(firstPos), pos);
    ctx.lineTo(snap(lastPos), pos);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(pos, snap(firstPos));
    ctx.lineTo(pos, snap(lastPos));
    ctx.stroke();
  }

  // 5. 星位（天元與四角星位）
  const hoshiRadius = Math.max(2.6, cellSize * 0.13);
  ctx.fillStyle = '#342212';
  for (const coord of HOSHI_COORDS[boardSize]) {
    const pt = cellToCanvasPoint(metrics, coord);
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, hoshiRadius, 0, Math.PI * 2);
    ctx.fill();
  }

  // 6. 低調外框座標（A–K / A–O 與 1–11 / 1–15）
  const fontSize = Math.max(8, Math.min(11, cellSize * 0.34));
  ctx.fillStyle = 'rgba(75, 50, 28, 0.62)';
  ctx.font = `600 ${fontSize.toFixed(1)}px "Noto Sans TC", "PingFang TC", "Microsoft JhengHei", system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  const bottomLabelY = boardPx - padding * 0.44;
  const leftLabelX = padding * 0.44;
  for (let i = 0; i < boardSize; i++) {
    const colX = padding + i * cellSize;
    ctx.fillText(BOARD_COL_LABELS[i] ?? '', colX, bottomLabelY);

    const rowY = padding + i * cellSize;
    ctx.fillText(String(i + 1), leftLabelX, rowY);
  }
}

function getOrCreateWoodBase(
  metrics: BoardMetrics,
  dpr: number,
): HTMLCanvasElement | null {
  if (typeof document === 'undefined') {
    return null;
  }
  const roundedPx = Math.round(metrics.boardPx);
  const key = `${metrics.boardSize}:${roundedPx}:${dpr}`;
  const cached = woodBaseCache.get(key);
  if (cached) {
    return cached;
  }

  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(metrics.boardPx * dpr));
  canvas.height = Math.max(1, Math.round(metrics.boardPx * dpr));
  const offCtx = canvas.getContext('2d');
  if (!offCtx) {
    return null;
  }
  offCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  paintWoodAndGrid(offCtx, metrics);

  if (woodBaseCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = woodBaseCache.keys().next().value;
    if (oldestKey !== undefined) {
      woodBaseCache.delete(oldestKey);
    }
  }
  woodBaseCache.set(key, canvas);
  return canvas;
}

function drawStone(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  color: Color,
  alpha = 1,
): void {
  ctx.save();
  ctx.globalAlpha = alpha;

  // 柔和落影
  if (alpha > 0.7) {
    ctx.fillStyle = 'rgba(38, 22, 8, 0.36)';
    ctx.beginPath();
    ctx.arc(cx + radius * 0.13, cy + radius * 0.17, radius * 0.99, 0, Math.PI * 2);
    ctx.fill();
  }

  // 立體光澤漸層球面
  const grad = ctx.createRadialGradient(
    cx - radius * 0.3,
    cy - radius * 0.3,
    radius * 0.08,
    cx,
    cy,
    radius,
  );
  if (color === 'black') {
    grad.addColorStop(0, '#5E626A');
    grad.addColorStop(0.45, '#272A30');
    grad.addColorStop(1, '#0E1014');
  } else {
    grad.addColorStop(0, '#FFFFFF');
    grad.addColorStop(0.62, '#F4F0E8');
    grad.addColorStop(1, '#C7BFB0');
  }

  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.fill();

  if (color === 'black') {
    // 微小高光點
    ctx.save();
    ctx.translate(cx - radius * 0.3, cy - radius * 0.32);
    ctx.rotate(-Math.PI / 5);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.24)';
    ctx.beginPath();
    ctx.ellipse(0, 0, radius * 0.22, radius * 0.12, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  } else {
    // 白子邊緣細線增強對比
    ctx.strokeStyle = 'rgba(100, 86, 68, 0.35)';
    ctx.lineWidth = Math.max(0.8, radius * 0.06);
    ctx.beginPath();
    ctx.arc(cx, cy, radius - ctx.lineWidth * 0.4, 0, Math.PI * 2);
    ctx.stroke();
  }

  ctx.restore();
}

function drawLastMoveMarker(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  color: Color,
  showMoveNumbers: boolean,
): void {
  ctx.save();
  // 高對比外圈標記（顯示手數時略靠外緣避免與數字重疊）
  ctx.strokeStyle = '#E0312C';
  ctx.lineWidth = Math.max(1.8, showMoveNumbers ? radius * 0.18 : radius * 0.14);
  ctx.beginPath();
  ctx.arc(cx, cy, showMoveNumbers ? radius * 0.94 : radius * 0.88, 0, Math.PI * 2);
  ctx.stroke();

  if (!showMoveNumbers) {
    ctx.fillStyle = color === 'black' ? '#FF5247' : '#D92B2B';
    ctx.beginPath();
    ctx.arc(cx, cy, Math.max(2.2, radius * 0.19), 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function drawMoveNumber(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  color: Color,
  moveNumber: number,
): void {
  const text = String(moveNumber);
  const scale = text.length >= 3 ? 0.72 : 0.9;
  const fontSize = Math.max(8, radius * scale);
  ctx.save();
  ctx.fillStyle = color === 'black' ? '#FFFFFF' : '#1F1812';
  ctx.font = `700 ${fontSize.toFixed(1)}px "SF Pro Text", "Noto Sans TC", "PingFang TC", system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, cx, cy + 0.5);
  ctx.restore();
}

function drawWinLine(
  ctx: CanvasRenderingContext2D,
  winLine: FiveLine,
  metrics: BoardMetrics,
  showMoveNumbers: boolean,
  pulsePhase: number | undefined,
): void {
  const pulse =
    pulsePhase !== undefined ? 0.5 + 0.5 * Math.sin(pulsePhase) : 0.65;
  const first = cellToCanvasPoint(metrics, winLine[0]);
  const last = cellToCanvasPoint(metrics, winLine[4]);
  const r = metrics.stoneRadius;
  const beamAlpha = showMoveNumbers ? 0.34 + pulse * 0.2 : 0.48 + pulse * 0.32;

  ctx.save();
  // 發光金色連線（顯示手數時降低不透明度避免遮蔽數字）
  ctx.strokeStyle = `rgba(255, 217, 94, ${beamAlpha.toFixed(3)})`;
  ctx.lineWidth = r * (showMoveNumbers ? 0.42 + pulse * 0.1 : 0.5 + pulse * 0.14);
  ctx.lineCap = 'round';
  ctx.shadowColor = '#FFB703';
  ctx.shadowBlur = 10 + pulse * 8;
  ctx.beginPath();
  ctx.moveTo(first.x, first.y);
  ctx.lineTo(last.x, last.y);
  ctx.stroke();

  // 五子外圍脈動光環
  ctx.lineWidth = Math.max(2.2, r * 0.22);
  ctx.strokeStyle = `rgba(255, 226, 118, ${(0.78 + pulse * 0.22).toFixed(3)})`;
  for (const coord of winLine) {
    const pt = cellToCanvasPoint(metrics, coord);
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, r * (1.03 + pulse * 0.08), 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.restore();
}

function drawHintMarker(
  ctx: CanvasRenderingContext2D,
  coord: Coord,
  metrics: BoardMetrics,
  pulsePhase: number | undefined,
): void {
  const pt = cellToCanvasPoint(metrics, coord);
  const pulse =
    pulsePhase !== undefined ? 0.5 + 0.5 * Math.sin(pulsePhase) : 0.7;
  const r = metrics.stoneRadius;

  ctx.save();
  ctx.fillStyle = `rgba(26, 143, 107, ${(0.12 + pulse * 0.14).toFixed(3)})`;
  ctx.beginPath();
  ctx.arc(pt.x, pt.y, r * (0.9 + pulse * 0.1), 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = '#1A8F6B';
  ctx.lineWidth = Math.max(2.4, r * 0.2);
  ctx.beginPath();
  ctx.arc(pt.x, pt.y, r * 0.78, 0, Math.PI * 2);
  ctx.stroke();

  ctx.strokeStyle = 'rgba(255, 251, 244, 0.92)';
  ctx.lineWidth = Math.max(1.2, r * 0.1);
  ctx.beginPath();
  ctx.arc(pt.x, pt.y, r * 0.62, 0, Math.PI * 2);
  ctx.stroke();

  ctx.fillStyle = '#1A8F6B';
  ctx.beginPath();
  ctx.arc(pt.x, pt.y, Math.max(2.6, r * 0.2), 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawBoardDynamic(
  ctx: CanvasRenderingContext2D,
  state: BoardRenderState,
  metrics: BoardMetrics,
  includeHover: boolean,
): void {
  const { boardSize, boardCells, moves, showMoveNumbers, winLine, hintMove } = state;
  const r = metrics.stoneRadius;

  // 桌面滑鼠懸停半透明預覽子（僅空位）
  if (includeHover && state.isInteractive && state.hoverCell) {
    const idx = state.hoverCell.row * boardSize + state.hoverCell.col;
    if (boardCells[idx] === CELL_EMPTY) {
      const pt = cellToCanvasPoint(metrics, state.hoverCell);
      drawStone(ctx, pt.x, pt.y, r, state.humanColor, 0.35);
    }
  }

  // 繪製盤面所有棋子（以 moves 順序確保手數對應準確）
  const moveIndexMap = new Map<number, number>();
  for (let i = 0; i < moves.length; i++) {
    const m = moves[i];
    moveIndexMap.set(m.row * boardSize + m.col, i + 1);
  }

  for (let row = 0; row < boardSize; row++) {
    for (let col = 0; col < boardSize; col++) {
      const idx = row * boardSize + col;
      const cell = boardCells[idx];
      if (cell !== CELL_BLACK && cell !== CELL_WHITE) continue;
      const color: Color = cell === CELL_BLACK ? 'black' : 'white';
      const pt = cellToCanvasPoint(metrics, { row, col });
      drawStone(ctx, pt.x, pt.y, r, color, 1);

      if (showMoveNumbers) {
        const moveNo = moveIndexMap.get(idx);
        if (moveNo !== undefined) {
          drawMoveNumber(ctx, pt.x, pt.y, r, color, moveNo);
        }
      }
    }
  }

  // 最後一手高辨識度標記
  if (moves.length > 0) {
    const last = moves[moves.length - 1];
    const pt = cellToCanvasPoint(metrics, last);
    drawLastMoveMarker(ctx, pt.x, pt.y, r, last.color, showMoveNumbers);
  }

  // 勝負五子發光連線與光環
  if (winLine) {
    drawWinLine(ctx, winLine, metrics, showMoveNumbers, state.pulsePhase);
  }

  // AI 提示雙圈翡翠標記（絕不預標禁手點）
  if (hintMove) {
    const idx = hintMove.row * boardSize + hintMove.col;
    if (boardCells[idx] === CELL_EMPTY) {
      drawHintMarker(ctx, hintMove, metrics, state.pulsePhase);
    }
  }
}

function drawBoardBase(
  ctx: CanvasRenderingContext2D,
  metrics: BoardMetrics,
  dpr: number,
): void {
  const cached = getOrCreateWoodBase(metrics, dpr);
  if (cached) {
    ctx.drawImage(cached, 0, 0, metrics.boardPx, metrics.boardPx);
    return;
  }
  paintWoodAndGrid(ctx, metrics);
}

function drawCrosshair(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  armLength: number,
): void {
  const gap = Math.max(4, armLength * 0.28);
  ctx.save();
  ctx.lineCap = 'round';
  const strokeCross = (strokeStyle: string, lineWidth: number) => {
    ctx.strokeStyle = strokeStyle;
    ctx.lineWidth = lineWidth;
    ctx.beginPath();
    ctx.moveTo(cx - armLength, cy);
    ctx.lineTo(cx - gap, cy);
    ctx.moveTo(cx + gap, cy);
    ctx.lineTo(cx + armLength, cy);
    ctx.moveTo(cx, cy - armLength);
    ctx.lineTo(cx, cy - gap);
    ctx.moveTo(cx, cy + gap);
    ctx.lineTo(cx, cy + armLength);
    ctx.stroke();
  };
  strokeCross('rgba(255, 251, 244, 0.85)', 3.2);
  strokeCross('#8B3A2B', 1.4);
  ctx.restore();
}

function drawCancelX(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  halfSize: number,
): void {
  ctx.save();
  ctx.lineCap = 'round';
  ctx.strokeStyle = 'rgba(255, 251, 244, 0.9)';
  ctx.lineWidth = 4.6;
  ctx.beginPath();
  ctx.moveTo(cx - halfSize, cy - halfSize);
  ctx.lineTo(cx + halfSize, cy + halfSize);
  ctx.moveTo(cx + halfSize, cy - halfSize);
  ctx.lineTo(cx - halfSize, cy + halfSize);
  ctx.stroke();

  ctx.strokeStyle = '#5A4A3C';
  ctx.lineWidth = 2.4;
  ctx.beginPath();
  ctx.moveTo(cx - halfSize, cy - halfSize);
  ctx.lineTo(cx + halfSize, cy + halfSize);
  ctx.moveTo(cx + halfSize, cy - halfSize);
  ctx.lineTo(cx - halfSize, cy + halfSize);
  ctx.stroke();
  ctx.restore();
}

/**
 * 繪製主棋盤（呼叫端應已依 `dpr` 縮放 canvas backing store 與 transform）。
 */
export function renderBoard(
  ctx: CanvasRenderingContext2D,
  state: BoardRenderState,
  metrics: BoardMetrics,
  dpr?: number,
): void {
  ctx.clearRect(0, 0, metrics.boardPx, metrics.boardPx);
  drawBoardBase(ctx, metrics, resolveDpr(dpr));
  drawBoardDynamic(ctx, state, metrics, true);
}

/**
 * 繪製圓形觸控放大鏡（共用相同木紋與棋子繪製邏輯，且絕不洩漏專業禁手狀態）。
 */
export function renderLoupe(
  ctx: CanvasRenderingContext2D,
  state: BoardRenderState,
  metrics: BoardMetrics,
  pointerBoardPos: CanvasPoint,
  loupeDiameter: number,
  zoom: number,
  targetCell: Coord | null,
  dpr?: number,
): void {
  const radius = loupeDiameter / 2;
  ctx.clearRect(0, 0, loupeDiameter, loupeDiameter);

  ctx.save();
  ctx.beginPath();
  ctx.arc(radius, radius, radius, 0, Math.PI * 2);
  ctx.clip();

  // 棋盤邊緣外的深木襯底
  ctx.fillStyle = '#5A3E24';
  ctx.fillRect(0, 0, loupeDiameter, loupeDiameter);

  ctx.save();
  ctx.translate(radius, radius);
  ctx.scale(zoom, zoom);
  ctx.translate(-pointerBoardPos.x, -pointerBoardPos.y);

  drawBoardBase(ctx, metrics, resolveDpr(dpr));
  drawBoardDynamic(ctx, state, metrics, false);

  if (targetCell !== null) {
    const idx = targetCell.row * metrics.boardSize + targetCell.col;
    const isEmpty = state.boardCells[idx] === CELL_EMPTY;
    const pt = cellToCanvasPoint(metrics, targetCell);
    if (isEmpty) {
      // 空位顯示半透明落子預覽與準星（不標示禁手）
      drawStone(
        ctx,
        pt.x,
        pt.y,
        metrics.stoneRadius,
        state.humanColor,
        0.55,
      );
      drawCrosshair(ctx, pt.x, pt.y, metrics.stoneRadius * 1.15);
    } else {
      // 已有棋子顯示中性取消符號
      drawCancelX(ctx, pt.x, pt.y, metrics.stoneRadius * 0.48);
    }
  }
  ctx.restore();

  if (targetCell === null) {
    // 滑出棋盤邊界時於放大鏡中央顯示中性取消符號
    drawCancelX(ctx, radius, radius, 11);
  }

  // 細微玻璃高光內緣
  const edgeGrad = ctx.createRadialGradient(
    radius,
    radius,
    radius * 0.72,
    radius,
    radius,
    radius,
  );
  edgeGrad.addColorStop(0, 'rgba(0, 0, 0, 0)');
  edgeGrad.addColorStop(1, 'rgba(42, 26, 12, 0.22)');
  ctx.fillStyle = edgeGrad;
  ctx.fillRect(0, 0, loupeDiameter, loupeDiameter);

  ctx.restore();
}
