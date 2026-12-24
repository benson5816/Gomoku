import {
  CELL_BLACK,
  CELL_EMPTY,
  DIRECTIONS,
} from './types';
import type {
  Board,
  BoardSize,
  ForbiddenCheckResult,
  StoneCell,
} from './types';

export const MAX_FORBIDDEN_DEPTH = 16;

const NOT_FORBIDDEN: ForbiddenCheckResult = { forbidden: false };

function inBoundsRaw(size: BoardSize, row: number, col: number): boolean {
  return row >= 0 && row < size && col >= 0 && col < size;
}

function getRunSpanRaw(
  cells: Uint8Array,
  size: BoardSize,
  row: number,
  col: number,
  dr: number,
  dc: number,
  cell: StoneCell,
): { neg: number; pos: number; length: number } {
  let neg = 0;
  let r = row - dr;
  let c = col - dc;
  while (r >= 0 && r < size && c >= 0 && c < size && cells[r * size + c] === cell) {
    neg += 1;
    r -= dr;
    c -= dc;
  }

  let pos = 0;
  r = row + dr;
  c = col + dc;
  while (r >= 0 && r < size && c >= 0 && c < size && cells[r * size + c] === cell) {
    pos += 1;
    r += dr;
    c += dc;
  }

  return { neg, pos, length: neg + 1 + pos };
}

function isStraightFourAt(
  cells: Uint8Array,
  size: BoardSize,
  pr: number,
  pc: number,
  dr: number,
  dc: number,
): boolean {
  const span = getRunSpanRaw(cells, size, pr, pc, dr, dc, CELL_BLACK);
  if (span.length !== 4) return false;

  const lr = pr - (span.neg + 1) * dr;
  const lc = pc - (span.neg + 1) * dc;
  const rr = pr + (span.pos + 1) * dr;
  const rc = pc + (span.pos + 1) * dc;

  if (!inBoundsRaw(size, lr, lc) || cells[lr * size + lc] !== CELL_EMPTY) return false;
  if (!inBoundsRaw(size, rr, rc) || cells[rr * size + rc] !== CELL_EMPTY) return false;

  const llr = lr - dr;
  const llc = lc - dc;
  if (inBoundsRaw(size, llr, llc) && cells[llr * size + llc] === CELL_BLACK) return false;

  const rrr = rr + dr;
  const rrc = rc + dc;
  if (inBoundsRaw(size, rrr, rrc) && cells[rrr * size + rrc] === CELL_BLACK) return false;

  return true;
}

export function countFoursOnAxis(
  cells: Uint8Array,
  size: BoardSize,
  r: number,
  c: number,
  dr: number,
  dc: number,
): number {
  let count = 0;
  let k1 = 0;
  let k2 = 0;

  for (let k = -4; k <= 4; k++) {
    if (k === 0) continue;
    const pr = r + k * dr;
    const pc = c + k * dc;
    if (!inBoundsRaw(size, pr, pc)) continue;
    const pidx = pr * size + pc;
    if (cells[pidx] !== CELL_EMPTY) continue;

    cells[pidx] = CELL_BLACK;
    const span = getRunSpanRaw(cells, size, pr, pc, dr, dc, CELL_BLACK);
    cells[pidx] = CELL_EMPTY;

    if (span.length === 5 && -span.pos <= k && k <= span.neg) {
      if (count === 0) {
        k1 = k;
      } else if (count === 1) {
        k2 = k;
      }
      count += 1;
    }
  }

  if (count <= 1) return count;
  if (count === 2) {
    // Distinguish a single straight four (_BBBB_) from same-line double-fours.
    if (k2 - k1 === 5) {
      let allBlack = true;
      for (let m = k1 + 1; m < k2; m++) {
        if (cells[(r + m * dr) * size + (c + m * dc)] !== CELL_BLACK) {
          allBlack = false;
          break;
        }
      }
      if (allBlack) return 1;
    }
    return 2;
  }

  return count;
}

export function hasLiveThreeOnAxis(
  cells: Uint8Array,
  size: BoardSize,
  r: number,
  c: number,
  dr: number,
  dc: number,
  depth = 0,
): boolean {
  for (let k = -3; k <= 3; k++) {
    if (k === 0) continue;
    const pr = r + k * dr;
    const pc = c + k * dc;
    if (!inBoundsRaw(size, pr, pc)) continue;
    const pidx = pr * size + pc;
    if (cells[pidx] !== CELL_EMPTY) continue;

    cells[pidx] = CELL_BLACK;
    const span = getRunSpanRaw(cells, size, pr, pc, dr, dc, CELL_BLACK);
    const isSF =
      span.length === 4 &&
      -span.pos <= k &&
      k <= span.neg &&
      isStraightFourAt(cells, size, pr, pc, dr, dc);
    // Restore before recursing because checkForbiddenInternal requires an empty target cell.
    cells[pidx] = CELL_EMPTY;

    if (isSF) {
      const res = checkForbiddenInternal(cells, size, pr, pc, depth + 1);
      if (!res.forbidden) return true;
    }
  }

  return false;
}

function checkForbiddenInternal(
  cells: Uint8Array,
  size: BoardSize,
  r: number,
  c: number,
  depth: number,
): ForbiddenCheckResult {
  if (depth > MAX_FORBIDDEN_DEPTH) return NOT_FORBIDDEN;
  const idx = r * size + c;
  cells[idx] = CELL_BLACK;
  try {
    let maxRun = 0;
    for (let d = 0; d < 4; d++) {
      const [dr, dc] = DIRECTIONS[d];
      const { length } = getRunSpanRaw(cells, size, r, c, dr, dc, CELL_BLACK);
      if (length === 5) return NOT_FORBIDDEN;
      if (length > maxRun) maxRun = length;
    }

    if (maxRun >= 6) {
      return {
        forbidden: true,
        reason: 'overline',
        detail: { liveThrees: 0, fours: 0, maxRun },
      };
    }

    let totalFours = 0;
    let totalThrees = 0;
    for (let d = 0; d < 4; d++) {
      const [dr, dc] = DIRECTIONS[d];
      const fours = countFoursOnAxis(cells, size, r, c, dr, dc);
      totalFours += fours;
      if (fours === 0 && hasLiveThreeOnAxis(cells, size, r, c, dr, dc, depth)) {
        totalThrees += 1;
      }
    }

    if (totalFours >= 2) {
      return {
        forbidden: true,
        reason: 'double-four',
        detail: { liveThrees: totalThrees, fours: totalFours, maxRun },
      };
    }

    if (totalThrees >= 2) {
      return {
        forbidden: true,
        reason: 'double-three',
        detail: { liveThrees: totalThrees, fours: totalFours, maxRun },
      };
    }

    return NOT_FORBIDDEN;
  } finally {
    cells[idx] = CELL_EMPTY;
  }
}

export function checkForbiddenRaw(
  cells: Uint8Array,
  size: BoardSize,
  row: number,
  col: number,
): ForbiddenCheckResult {
  if (!Number.isInteger(row) || !Number.isInteger(col)) return NOT_FORBIDDEN;
  if (!inBoundsRaw(size, row, col)) return NOT_FORBIDDEN;
  if (cells[row * size + col] !== CELL_EMPTY) return NOT_FORBIDDEN;
  return checkForbiddenInternal(cells, size, row, col, 0);
}

export function checkForbidden(board: Board, row: number, col: number): ForbiddenCheckResult {
  return checkForbiddenRaw(board.cells, board.size, row, col);
}
