import { checkForbiddenRaw, hasLiveThreeOnAxis } from './renju';
import { getRunSpanRaw } from './rules';
import {
  CELL_BLACK,
  CELL_EMPTY,
  CELL_WHITE,
  COLOR_TO_CELL,
  DIRECTIONS,
} from './types';
import type {
  Board,
  BoardSize,
  Color,
  Coord,
  RuleMode,
  StoneCell,
} from './types';

export const WIN_SCORE = 10_000_000;
export const OPEN_FOUR_SCORE = 1_000_000;
export const DOUBLE_FOUR_SCORE = 950_000;
export const FOUR_THREE_SCORE = 500_000;
export const DOUBLE_THREE_SCORE = 250_000;
export const SIMPLE_FOUR_SCORE = 100_000;
export const LIVE_THREE_SCORE = 15_000;
export const SLEEP_THREE_SCORE = 1_500;
export const LIVE_TWO_SCORE = 800;
export const SLEEP_TWO_SCORE = 150;
export const LIVE_ONE_SCORE = 20;

export interface ThreatSummary {
  readonly isWin: boolean;
  readonly isStraightFour: boolean;
  readonly fours: number;
  readonly liveThrees: number;
  readonly isFourThree: boolean;
  readonly isDoubleFour: boolean;
  readonly isDoubleThree: boolean;
}

interface LineCounts {
  fives: number;
  openFours: number;
  simpleFours: number;
  liveThrees: number;
  sleepThrees: number;
  liveTwos: number;
  sleepTwos: number;
  liveOnes: number;
}

// Module-scoped scratch buffers avoid allocations inside the search hot loop.
// Indices 0..1 and len+2..len+3 hold wall sentinel 2 for branch-free lookahead.
const LINE_BUF = new Uint8Array(19);
const COUNTS_A: LineCounts = {
  fives: 0,
  openFours: 0,
  simpleFours: 0,
  liveThrees: 0,
  sleepThrees: 0,
  liveTwos: 0,
  sleepTwos: 0,
  liveOnes: 0,
};
const COUNTS_B: LineCounts = {
  fives: 0,
  openFours: 0,
  simpleFours: 0,
  liveThrees: 0,
  sleepThrees: 0,
  liveTwos: 0,
  sleepTwos: 0,
  liveOnes: 0,
};
const LINE_SINGLE: LineCounts = {
  fives: 0,
  openFours: 0,
  simpleFours: 0,
  liveThrees: 0,
  sleepThrees: 0,
  liveTwos: 0,
  sleepTwos: 0,
  liveOnes: 0,
};

function resetCounts(c: LineCounts): void {
  c.fives = 0;
  c.openFours = 0;
  c.simpleFours = 0;
  c.liveThrees = 0;
  c.sleepThrees = 0;
  c.liveTwos = 0;
  c.sleepTwos = 0;
  c.liveOnes = 0;
}

function playableSpan(l: number, r: number): number {
  let pl = l - 1;
  while (LINE_BUF[pl] !== 2) pl -= 1;
  let pr = r + 1;
  while (LINE_BUF[pr] !== 2) pr += 1;
  return pr - pl - 1;
}

function rangeMask(l: number, r: number): number {
  // Coordinates are in 2..16 (15 cells max), safely within a 32-bit signed mask.
  return ((1 << (r - l + 1)) - 1) << l;
}

function fillLineBuf(
  cells: Uint8Array,
  size: BoardSize,
  startR: number,
  startC: number,
  dr: number,
  dc: number,
  len: number,
  stone: StoneCell,
): boolean {
  LINE_BUF[0] = 2;
  LINE_BUF[1] = 2;
  let hasStone = false;
  let r = startR;
  let c = startC;
  for (let i = 0; i < len; i++) {
    const val = cells[r * size + c];
    if (val === CELL_EMPTY) {
      LINE_BUF[i + 2] = 0;
    } else if (val === stone) {
      LINE_BUF[i + 2] = 1;
      hasStone = true;
    } else {
      LINE_BUF[i + 2] = 2;
    }
    r += dr;
    c += dc;
  }
  LINE_BUF[len + 2] = 2;
  LINE_BUF[len + 3] = 2;
  return hasStone;
}

function analyzeLineBuf(len: number, exactOnly: boolean, out: LineCounts): void {
  const end = len + 2;
  let usedMask = 0;

  // Pass 1: exact fives (and overlines, which are dead for Renju Black).
  let i = 2;
  while (i < end) {
    if (LINE_BUF[i] !== 1) {
      i += 1;
      continue;
    }
    const l = i;
    while (i < end && LINE_BUF[i] === 1) i += 1;
    const r = i - 1;
    const runLen = r - l + 1;
    if (runLen >= 5) {
      if (!exactOnly || runLen === 5) {
        out.fives += 1;
      }
      usedMask |= rangeMask(l, r);
    }
  }

  // Pass 2: contiguous fours.
  i = 2;
  while (i < end) {
    if (LINE_BUF[i] !== 1) {
      i += 1;
      continue;
    }
    const l = i;
    while (i < end && LINE_BUF[i] === 1) i += 1;
    const r = i - 1;
    const runLen = r - l + 1;
    if (runLen === 4) {
      const mask = rangeMask(l, r);
      if ((usedMask & mask) === 0) {
        const leftOpen = LINE_BUF[l - 1] === 0 && (!exactOnly || LINE_BUF[l - 2] !== 1);
        const rightOpen = LINE_BUF[r + 1] === 0 && (!exactOnly || LINE_BUF[r + 2] !== 1);
        if (leftOpen && rightOpen) {
          out.openFours += 1;
        } else if (leftOpen || rightOpen) {
          out.simpleFours += 1;
        }
        usedMask |= mask;
      }
    }
  }

  // Pass 3: gapped fours (BBB_B, BB_BB, B_BBB, and same-line double-fours).
  // Accumulate used bits after the loop so B_BBB_B / BB_BB_BB / BBB_B_BBB count both gaps.
  let gapFourUsed = 0;
  for (let g = 3; g < end - 1; g++) {
    if (LINE_BUF[g] !== 0 || LINE_BUF[g - 1] !== 1 || LINE_BUF[g + 1] !== 1) continue;
    let l = g - 1;
    while (LINE_BUF[l - 1] === 1) l -= 1;
    let r = g + 1;
    while (LINE_BUF[r + 1] === 1) r += 1;
    const total = r - l + 1; // includes g
    const mask = rangeMask(l, r) & ~(1 << g);
    if ((usedMask & mask) !== 0) continue;
    if (exactOnly ? total === 5 : total >= 5) {
      out.simpleFours += 1;
      gapFourUsed |= mask;
    }
  }
  usedMask |= gapFourUsed;

  // Pass 4: contiguous threes.
  i = 2;
  while (i < end) {
    if (LINE_BUF[i] !== 1) {
      i += 1;
      continue;
    }
    const l = i;
    while (i < end && LINE_BUF[i] === 1) i += 1;
    const r = i - 1;
    const runLen = r - l + 1;
    if (runLen === 3) {
      const mask = rangeMask(l, r);
      if ((usedMask & mask) === 0 && playableSpan(l, r) >= 5) {
        const leftOuterClear = LINE_BUF[l - 1] === 0 && (!exactOnly || LINE_BUF[l - 2] !== 1);
        const rightOuterClear = LINE_BUF[r + 1] === 0 && (!exactOnly || LINE_BUF[r + 2] !== 1);
        const canLeftSF =
          leftOuterClear &&
          rightOuterClear &&
          LINE_BUF[l - 2] === 0 &&
          (!exactOnly || LINE_BUF[l - 3] !== 1);
        const canRightSF =
          leftOuterClear &&
          rightOuterClear &&
          LINE_BUF[r + 2] === 0 &&
          (!exactOnly || LINE_BUF[r + 3] !== 1);
        if (canLeftSF || canRightSF) {
          out.liveThrees += 1;
        } else {
          out.sleepThrees += 1;
        }
        usedMask |= mask;
      }
    }
  }

  // Pass 5: single-gap jump threes (B_BB, BB_B).
  for (let g = 3; g < end - 1; g++) {
    if (LINE_BUF[g] !== 0 || LINE_BUF[g - 1] !== 1 || LINE_BUF[g + 1] !== 1) continue;
    let l = g - 1;
    while (LINE_BUF[l - 1] === 1) l -= 1;
    let r = g + 1;
    while (LINE_BUF[r + 1] === 1) r += 1;
    const stones = r - l; // excludes g
    if (stones !== 3) continue;
    const mask = rangeMask(l, r) & ~(1 << g);
    if ((usedMask & mask) !== 0) continue;
    if (playableSpan(l, r) < 5) continue;
    const isLive =
      LINE_BUF[l - 1] === 0 &&
      LINE_BUF[r + 1] === 0 &&
      (!exactOnly || (LINE_BUF[l - 2] !== 1 && LINE_BUF[r + 2] !== 1));
    if (isLive) {
      out.liveThrees += 1;
    } else {
      out.sleepThrees += 1;
    }
    usedMask |= mask;
  }

  // Pass 5b: double-gap sleep threes (B_B_B).
  for (let a = 2; a + 4 < end; a++) {
    if (
      LINE_BUF[a] === 1 &&
      LINE_BUF[a + 1] === 0 &&
      LINE_BUF[a + 2] === 1 &&
      LINE_BUF[a + 3] === 0 &&
      LINE_BUF[a + 4] === 1
    ) {
      const mask = (1 << a) | (1 << (a + 2)) | (1 << (a + 4));
      if ((usedMask & mask) === 0) {
        out.sleepThrees += 1;
        usedMask |= mask;
      }
    }
  }

  // Pass 6: contiguous twos, jump twos, and isolated live ones.
  i = 2;
  while (i < end) {
    if (LINE_BUF[i] !== 1) {
      i += 1;
      continue;
    }
    const l = i;
    while (i < end && LINE_BUF[i] === 1) i += 1;
    const r = i - 1;
    const runLen = r - l + 1;
    if (runLen === 2) {
      const mask = rangeMask(l, r);
      if ((usedMask & mask) === 0 && playableSpan(l, r) >= 5) {
        const bothOpen = LINE_BUF[l - 1] === 0 && LINE_BUF[r + 1] === 0;
        const hasRoom = LINE_BUF[l - 2] === 0 || LINE_BUF[r + 2] === 0;
        if (bothOpen && hasRoom) {
          out.liveTwos += 1;
        } else {
          out.sleepTwos += 1;
        }
        usedMask |= mask;
      }
    }
  }

  for (let g = 3; g < end - 1; g++) {
    if (LINE_BUF[g] !== 0 || LINE_BUF[g - 1] !== 1 || LINE_BUF[g + 1] !== 1) continue;
    const mask = (1 << (g - 1)) | (1 << (g + 1));
    if ((usedMask & mask) !== 0) continue;
    if (playableSpan(g - 1, g + 1) < 5) continue;
    const bothOpen = LINE_BUF[g - 2] === 0 && LINE_BUF[g + 2] === 0;
    const hasLeftRoom = g - 3 >= 0 && LINE_BUF[g - 3] === 0;
    const hasRightRoom = g + 3 < end + 2 && LINE_BUF[g + 3] === 0;
    if (bothOpen && (hasLeftRoom || hasRightRoom)) {
      out.liveTwos += 1;
    } else {
      out.sleepTwos += 1;
    }
    usedMask |= mask;
  }

  for (let p = 2; p < end; p++) {
    if (LINE_BUF[p] !== 1) continue;
    const bit = 1 << p;
    if ((usedMask & bit) !== 0) continue;
    if (playableSpan(p, p) >= 5 && LINE_BUF[p - 1] === 0 && LINE_BUF[p + 1] === 0) {
      if (LINE_BUF[p - 2] === 0 || LINE_BUF[p + 2] === 0) {
        out.liveOnes += 1;
      }
    }
  }
}

function accumulateLine(
  cells: Uint8Array,
  size: BoardSize,
  startR: number,
  startC: number,
  dr: number,
  dc: number,
  len: number,
  stone: StoneCell,
  exactOnly: boolean,
  out: LineCounts,
): void {
  if (len < 5) return;
  if (!fillLineBuf(cells, size, startR, startC, dr, dc, len, stone)) return;
  analyzeLineBuf(len, exactOnly, out);
}

function scoreCountsShape(c: LineCounts): number {
  if (c.fives > 0) return WIN_SCORE;
  const totalFours = c.openFours + c.simpleFours;
  let score = 0;

  if (c.openFours > 0) {
    score += OPEN_FOUR_SCORE;
  } else if (totalFours >= 2) {
    score += DOUBLE_FOUR_SCORE;
  } else if (c.simpleFours >= 1 && c.liveThrees >= 1) {
    score += FOUR_THREE_SCORE;
  } else if (c.liveThrees >= 2) {
    score += DOUBLE_THREE_SCORE;
  } else {
    score += c.simpleFours * SIMPLE_FOUR_SCORE;
    score += c.liveThrees * LIVE_THREE_SCORE;
  }

  // Add secondary shape terms without inflating an already counted combo headline.
  if (c.openFours > 0) {
    score += Math.max(0, c.openFours - 1) * SIMPLE_FOUR_SCORE + c.simpleFours * SIMPLE_FOUR_SCORE;
    score += c.liveThrees * LIVE_THREE_SCORE;
  } else if (totalFours >= 2) {
    score += (totalFours - 2) * SIMPLE_FOUR_SCORE + c.liveThrees * LIVE_THREE_SCORE;
  } else if (c.simpleFours >= 1 && c.liveThrees >= 1) {
    score += (c.liveThrees - 1) * LIVE_THREE_SCORE;
  } else if (c.liveThrees >= 2) {
    score += (c.liveThrees - 2) * LIVE_THREE_SCORE;
  }

  score += c.sleepThrees * SLEEP_THREE_SCORE;
  score += c.liveTwos * LIVE_TWO_SCORE;
  score += c.sleepTwos * SLEEP_TWO_SCORE;
  score += c.liveOnes * LIVE_ONE_SCORE;
  return score;
}

export function evaluateBoardRaw(
  cells: Uint8Array,
  size: BoardSize,
  colorToMove: Color,
  ruleMode: RuleMode,
): number {
  resetCounts(COUNTS_A);
  resetCounts(COUNTS_B);

  const myStone = COLOR_TO_CELL[colorToMove];
  const oppStone: StoneCell = myStone === CELL_BLACK ? CELL_WHITE : CELL_BLACK;
  const myExact = ruleMode === 'renju' && myStone === CELL_BLACK;
  const oppExact = ruleMode === 'renju' && oppStone === CELL_BLACK;

  // Horizontal and vertical lines
  for (let i = 0; i < size; i++) {
    accumulateLine(cells, size, i, 0, 0, 1, size, myStone, myExact, COUNTS_A);
    accumulateLine(cells, size, i, 0, 0, 1, size, oppStone, oppExact, COUNTS_B);
    accumulateLine(cells, size, 0, i, 1, 0, size, myStone, myExact, COUNTS_A);
    accumulateLine(cells, size, 0, i, 1, 0, size, oppStone, oppExact, COUNTS_B);
  }

  // Main diagonals (down-right)
  for (let r = 0; r <= size - 5; r++) {
    const len = size - r;
    accumulateLine(cells, size, r, 0, 1, 1, len, myStone, myExact, COUNTS_A);
    accumulateLine(cells, size, r, 0, 1, 1, len, oppStone, oppExact, COUNTS_B);
  }
  for (let c = 1; c <= size - 5; c++) {
    const len = size - c;
    accumulateLine(cells, size, 0, c, 1, 1, len, myStone, myExact, COUNTS_A);
    accumulateLine(cells, size, 0, c, 1, 1, len, oppStone, oppExact, COUNTS_B);
  }

  // Anti-diagonals (down-left)
  for (let r = 0; r <= size - 5; r++) {
    const len = size - r;
    accumulateLine(cells, size, r, size - 1, 1, -1, len, myStone, myExact, COUNTS_A);
    accumulateLine(cells, size, r, size - 1, 1, -1, len, oppStone, oppExact, COUNTS_B);
  }
  for (let c = 4; c <= size - 2; c++) {
    const len = c + 1;
    accumulateLine(cells, size, 0, c, 1, -1, len, myStone, myExact, COUNTS_A);
    accumulateLine(cells, size, 0, c, 1, -1, len, oppStone, oppExact, COUNTS_B);
  }

  if (COUNTS_A.fives > 0) return WIN_SCORE;
  if (COUNTS_B.fives > 0) return -WIN_SCORE;

  const myFours = COUNTS_A.openFours + COUNTS_A.simpleFours;
  const oppFours = COUNTS_B.openFours + COUNTS_B.simpleFours;

  const myShape = scoreCountsShape(COUNTS_A);
  const oppShape = scoreCountsShape(COUNTS_B);

  // Subtle center preference keeps openings balanced without skewing tactics.
  const half = Math.floor(size / 2);
  let centerBias = 0;
  for (let r = 0; r < size; r++) {
    const dr = Math.abs(r - half);
    const offset = r * size;
    for (let c = 0; c < size; c++) {
      const val = cells[offset + c];
      if (val === CELL_EMPTY) continue;
      const bonus = Math.max(0, half - Math.max(dr, Math.abs(c - half))) * 2;
      centerBias += val === myStone ? bonus : -bonus;
    }
  }

  // Turn advantage: having an immediate four on one's own turn wins next ply.
  if (myFours > 0) {
    return OPEN_FOUR_SCORE + myShape - oppShape + centerBias;
  }
  if (COUNTS_B.openFours > 0 || oppFours >= 2) {
    return -Math.round(OPEN_FOUR_SCORE * 0.92) + myShape - oppShape + centerBias;
  }
  if (oppFours === 1) {
    return -SIMPLE_FOUR_SCORE * 3 + myShape - Math.round(oppShape * 1.15) + centerBias;
  }

  // Unblocked live-three threat on own turn beats slow positional gains.
  if (COUNTS_A.liveThrees > 0 && COUNTS_B.liveThrees === 0) {
    return myShape - Math.round(oppShape * 1.1) + LIVE_THREE_SCORE + centerBias;
  }

  return myShape - Math.round(oppShape * 1.15) + centerBias;
}

export function evaluateBoard(board: Board, colorToMove: Color, ruleMode: RuleMode): number {
  return evaluateBoardRaw(board.cells, board.size, colorToMove, ruleMode);
}

function measureFourAxes(
  cells: Uint8Array,
  size: BoardSize,
  row: number,
  col: number,
  stone: StoneCell,
  exactOnly: boolean,
  out: LineCounts,
): void {
  resetCounts(out);
  for (let d = 0; d < 4; d++) {
    const [dr, dc] = DIRECTIONS[d];
    // Use a 6-cell radius along each axis to capture open ends and overline guards.
    let extBack = 6;
    if (dr > 0) extBack = Math.min(extBack, row);
    if (dc > 0) extBack = Math.min(extBack, col);
    if (dc < 0) extBack = Math.min(extBack, size - 1 - col);
    let extFwd = 6;
    if (dr > 0) extFwd = Math.min(extFwd, size - 1 - row);
    if (dc > 0) extFwd = Math.min(extFwd, size - 1 - col);
    if (dc < 0) extFwd = Math.min(extFwd, col);

    const extLen = extBack + 1 + extFwd;
    if (extLen < 5) continue;
    if (fillLineBuf(cells, size, row - extBack * dr, col - extBack * dc, dr, dc, extLen, stone)) {
      analyzeLineBuf(extLen, exactOnly, out);
    }
  }
}

export function scoreAxesForStoneRaw(
  cells: Uint8Array,
  size: BoardSize,
  row: number,
  col: number,
  stone: StoneCell,
  exactOnly: boolean,
): number {
  const idx = row * size + col;
  measureFourAxes(cells, size, row, col, stone, exactOnly, LINE_SINGLE);
  const before = scoreCountsShape(LINE_SINGLE);
  cells[idx] = stone;
  measureFourAxes(cells, size, row, col, stone, exactOnly, LINE_SINGLE);
  cells[idx] = CELL_EMPTY;
  const after = scoreCountsShape(LINE_SINGLE);
  if (LINE_SINGLE.fives > 0) return WIN_SCORE;
  return Math.max(0, after - before);
}

export function scoreMoveAtRaw(
  cells: Uint8Array,
  size: BoardSize,
  row: number,
  col: number,
  color: Color,
  ruleMode: RuleMode,
): number {
  const idx = row * size + col;
  if (cells[idx] !== CELL_EMPTY) return 0;

  const myStone = COLOR_TO_CELL[color];
  const oppStone: StoneCell = myStone === CELL_BLACK ? CELL_WHITE : CELL_BLACK;
  const myExact = ruleMode === 'renju' && myStone === CELL_BLACK;
  const oppExact = ruleMode === 'renju' && oppStone === CELL_BLACK;

  const attack = scoreAxesForStoneRaw(cells, size, row, col, myStone, myExact);
  let defense = 0;
  if (!oppExact || !checkForbiddenRaw(cells, size, row, col).forbidden) {
    defense = scoreAxesForStoneRaw(cells, size, row, col, oppStone, oppExact);
  }

  const half = Math.floor(size / 2);
  const centerBonus = Math.max(0, half - Math.max(Math.abs(row - half), Math.abs(col - half))) * 2;
  return Math.round(attack * 1.1 + defense + centerBonus);
}

export function scoreMoveAt(
  board: Board,
  row: number,
  col: number,
  color: Color,
  ruleMode: RuleMode,
): number {
  return scoreMoveAtRaw(board.cells, board.size, row, col, color, ruleMode);
}

function hasNeighborWithin1(
  cells: Uint8Array,
  size: BoardSize,
  row: number,
  col: number,
  stone: StoneCell,
): boolean {
  const rMin = row > 0 ? row - 1 : 0;
  const rMax = row + 1 < size ? row + 1 : size - 1;
  const cMin = col > 0 ? col - 1 : 0;
  const cMax = col + 1 < size ? col + 1 : size - 1;
  for (let r = rMin; r <= rMax; r++) {
    const off = r * size;
    for (let c = cMin; c <= cMax; c++) {
      if (cells[off + c] === stone) return true;
    }
  }
  return false;
}

export function getImmediateWinIndicesRaw(
  cells: Uint8Array,
  size: BoardSize,
  stone: StoneCell,
  requireExactFive: boolean,
  out: number[],
): number {
  out.length = 0;
  for (let r = 0; r < size; r++) {
    const off = r * size;
    for (let c = 0; c < size; c++) {
      const idx = off + c;
      if (cells[idx] !== CELL_EMPTY) continue;
      if (!hasNeighborWithin1(cells, size, r, c, stone)) continue;
      cells[idx] = stone;
      let won = false;
      for (let d = 0; d < 4; d++) {
        const [dr, dc] = DIRECTIONS[d];
        const { length } = getRunSpanRaw(cells, size, r, c, dr, dc, stone);
        if (requireExactFive ? length === 5 : length >= 5) {
          won = true;
          break;
        }
      }
      cells[idx] = CELL_EMPTY;
      if (won) out.push(idx);
    }
  }
  return out.length;
}

export function getImmediateWins(board: Board, color: Color, ruleMode: RuleMode): Coord[] {
  const stone = COLOR_TO_CELL[color];
  const requireExactFive = ruleMode === 'renju' && color === 'black';
  const indices: number[] = [];
  getImmediateWinIndicesRaw(board.cells, board.size, stone, requireExactFive, indices);
  const coords: Coord[] = [];
  for (let i = 0; i < indices.length; i++) {
    const idx = indices[i];
    coords.push({ row: Math.floor(idx / board.size), col: idx % board.size });
  }
  return coords;
}

export function getMakeFivePointsRaw(
  cells: Uint8Array,
  size: BoardSize,
  row: number,
  col: number,
  stone: StoneCell,
  requireExactFive: boolean,
  out: number[],
): number {
  out.length = 0;
  for (let d = 0; d < 4; d++) {
    const [dr, dc] = DIRECTIONS[d];
    for (let k = -4; k <= 4; k++) {
      if (k === 0) continue;
      const pr = row + k * dr;
      const pc = col + k * dc;
      if (pr < 0 || pr >= size || pc < 0 || pc >= size) continue;
      const pidx = pr * size + pc;
      if (cells[pidx] !== CELL_EMPTY) continue;
      cells[pidx] = stone;
      const span = getRunSpanRaw(cells, size, pr, pc, dr, dc, stone);
      cells[pidx] = CELL_EMPTY;
      const wins = requireExactFive ? span.length === 5 : span.length >= 5;
      if (wins && -span.pos <= k && k <= span.neg) {
        out.push(pidx);
      }
    }
  }
  return out.length;
}

export function getMakeFivePointsAfterMove(
  board: Board,
  row: number,
  col: number,
  color: Color,
  ruleMode: RuleMode,
): Coord[] {
  const { size, cells } = board;
  const stone = COLOR_TO_CELL[color];
  if (row < 0 || row >= size || col < 0 || col >= size) return [];
  if (cells[row * size + col] !== stone) return [];
  const requireExactFive = ruleMode === 'renju' && color === 'black';
  const indices: number[] = [];
  getMakeFivePointsRaw(cells, size, row, col, stone, requireExactFive, indices);
  const coords: Coord[] = [];
  for (let i = 0; i < indices.length; i++) {
    const idx = indices[i];
    coords.push({ row: Math.floor(idx / size), col: idx % size });
  }
  return coords;
}

function hasOpenFourMoveThrough(
  cells: Uint8Array,
  size: BoardSize,
  row: number,
  col: number,
  dr: number,
  dc: number,
  stone: StoneCell,
): boolean {
  for (let k = -3; k <= 3; k++) {
    if (k === 0) continue;
    const pr = row + k * dr;
    const pc = col + k * dc;
    if (pr < 0 || pr >= size || pc < 0 || pc >= size) continue;
    const pidx = pr * size + pc;
    if (cells[pidx] !== CELL_EMPTY) continue;

    cells[pidx] = stone;
    const pSpan = getRunSpanRaw(cells, size, pr, pc, dr, dc, stone);
    cells[pidx] = CELL_EMPTY;

    if (pSpan.length === 4 && -pSpan.pos <= k && k <= pSpan.neg) {
      const lr = pr - (pSpan.neg + 1) * dr;
      const lc = pc - (pSpan.neg + 1) * dc;
      const rr = pr + (pSpan.pos + 1) * dr;
      const rc = pc + (pSpan.pos + 1) * dc;
      if (
        lr >= 0 &&
        lr < size &&
        lc >= 0 &&
        lc < size &&
        cells[lr * size + lc] === CELL_EMPTY &&
        rr >= 0 &&
        rr < size &&
        rc >= 0 &&
        rc < size &&
        cells[rr * size + rc] === CELL_EMPTY
      ) {
        return true;
      }
    }
  }
  return false;
}

export function detectThreatsAt(
  board: Board,
  row: number,
  col: number,
  color: Color,
  ruleMode: RuleMode,
): ThreatSummary {
  const { size, cells } = board;
  const emptyResult: ThreatSummary = {
    isWin: false,
    isStraightFour: false,
    fours: 0,
    liveThrees: 0,
    isFourThree: false,
    isDoubleFour: false,
    isDoubleThree: false,
  };
  if (row < 0 || row >= size || col < 0 || col >= size) return emptyResult;
  const idx = row * size + col;
  if (cells[idx] !== CELL_EMPTY) return emptyResult;

  const stone = COLOR_TO_CELL[color];
  const exactOnly = ruleMode === 'renju' && color === 'black';
  cells[idx] = stone;

  let isWin = false;
  let isStraightFour = false;
  let fours = 0;
  let liveThrees = 0;

  try {
    for (let d = 0; d < 4; d++) {
      const [dr, dc] = DIRECTIONS[d];
      const span = getRunSpanRaw(cells, size, row, col, dr, dc, stone);
      if (exactOnly ? span.length === 5 : span.length >= 5) {
        isWin = true;
        continue;
      }
      if (exactOnly && span.length >= 6) {
        continue;
      }

      let axisFiveCount = 0;
      let k1 = 0;
      let k2 = 0;
      for (let k = -4; k <= 4; k++) {
        if (k === 0) continue;
        const pr = row + k * dr;
        const pc = col + k * dc;
        if (pr < 0 || pr >= size || pc < 0 || pc >= size) continue;
        const pidx = pr * size + pc;
        if (cells[pidx] !== CELL_EMPTY) continue;
        cells[pidx] = stone;
        const pSpan = getRunSpanRaw(cells, size, pr, pc, dr, dc, stone);
        cells[pidx] = CELL_EMPTY;
        if ((exactOnly ? pSpan.length === 5 : pSpan.length >= 5) && -pSpan.pos <= k && k <= pSpan.neg) {
          if (axisFiveCount === 0) k1 = k;
          else if (axisFiveCount === 1) k2 = k;
          axisFiveCount += 1;
        }
      }

      let axisFours = axisFiveCount;
      if (axisFiveCount === 2 && k2 - k1 === 5) {
        let contiguous = true;
        for (let m = k1 + 1; m < k2; m++) {
          if (cells[(row + m * dr) * size + (col + m * dc)] !== stone) {
            contiguous = false;
            break;
          }
        }
        if (contiguous) {
          axisFours = 1;
          isStraightFour = true;
        }
      }
      fours += axisFours;

      if (axisFours === 0) {
        // Check full-line axis without radius clipping and verify (row, col) belongs to the threat.
        const hasLiveThree = exactOnly
          ? hasLiveThreeOnAxis(cells, size, row, col, dr, dc, 0)
          : hasOpenFourMoveThrough(cells, size, row, col, dr, dc, stone);
        if (hasLiveThree) {
          liveThrees += 1;
        }
      }
    }
  } finally {
    cells[idx] = CELL_EMPTY;
  }

  return {
    isWin,
    isStraightFour,
    fours,
    liveThrees,
    isFourThree: fours >= 1 && liveThrees >= 1,
    isDoubleFour: fours >= 2,
    isDoubleThree: liveThrees >= 2,
  };
}
