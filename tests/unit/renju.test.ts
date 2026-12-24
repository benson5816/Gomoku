import { describe, expect, it } from 'vitest';
import { detectThreatsAt } from '../../src/engine/evaluator';
import { checkForbidden } from '../../src/engine/renju';
import { checkWinAt, cloneBoard, createBoard, toIndex, validateMove } from '../../src/engine/rules';
import { CELL_BLACK, CELL_WHITE } from '../../src/engine/types';
import type { Board, BoardSize, ForbiddenDetail, ForbiddenReason } from '../../src/engine/types';

function makeBoard(
  size: BoardSize,
  blacks: ReadonlyArray<readonly [number, number]>,
  whites: ReadonlyArray<readonly [number, number]> = [],
): Board {
  const board = createBoard(size);
  for (const [r, c] of blacks) {
    board.cells[toIndex(size, r, c)] = CELL_BLACK;
  }
  for (const [r, c] of whites) {
    board.cells[toIndex(size, r, c)] = CELL_WHITE;
  }
  return board;
}

interface RenjuCase {
  readonly id: string;
  readonly size: BoardSize;
  readonly blacks: ReadonlyArray<readonly [number, number]>;
  readonly whites: ReadonlyArray<readonly [number, number]>;
  readonly move: readonly [number, number];
  readonly forbidden: boolean;
  readonly reason?: ForbiddenReason;
  readonly detail?: Partial<ForbiddenDetail>;
}

const RENJU_MATRICES: readonly RenjuCase[] = [
  // B4: exact-5 precedence
  {
    id: 'B4-1 Exact 5 + Overline (6)',
    size: 15,
    blacks: [[7, 5], [7, 6], [7, 8], [7, 9], [4, 7], [5, 7], [6, 7], [8, 7], [9, 7]],
    whites: [],
    move: [7, 7],
    forbidden: false,
  },
  {
    id: 'B4-2 Exact 5 + Double-four',
    size: 15,
    blacks: [[7, 5], [7, 6], [7, 8], [7, 9], [4, 7], [5, 7], [6, 7], [4, 4], [5, 5], [6, 6]],
    whites: [],
    move: [7, 7],
    forbidden: false,
  },
  {
    id: 'B4-3 Exact 5 + Double-three',
    size: 15,
    blacks: [[7, 5], [7, 6], [7, 8], [7, 9], [5, 7], [6, 7], [5, 5], [6, 6]],
    whites: [],
    move: [7, 7],
    forbidden: false,
  },
  // B5: overline
  {
    id: 'B5-1 Overline 6',
    size: 15,
    blacks: [[7, 4], [7, 5], [7, 6], [7, 8], [7, 9]],
    whites: [],
    move: [7, 7],
    forbidden: true,
    reason: 'overline',
    detail: { maxRun: 6 },
  },
  {
    id: 'B5-2 Overline 7',
    size: 15,
    blacks: [[7, 4], [7, 5], [7, 6], [7, 8], [7, 9], [7, 10]],
    whites: [],
    move: [7, 7],
    forbidden: true,
    reason: 'overline',
    detail: { maxRun: 7 },
  },
  // B6: cross & same-line double-four
  {
    id: 'B6-1 Cross 4-4 (closed)',
    size: 15,
    blacks: [[7, 4], [7, 5], [7, 6], [4, 7], [5, 7], [6, 7]],
    whites: [[7, 3], [3, 7]],
    move: [7, 7],
    forbidden: true,
    reason: 'double-four',
    detail: { fours: 2 },
  },
  {
    id: 'B6-2 Cross 4-4 (broken BB_BB)',
    size: 15,
    blacks: [[7, 5], [7, 6], [7, 9], [5, 7], [6, 7], [9, 7]],
    whites: [],
    move: [7, 7],
    forbidden: true,
    reason: 'double-four',
    detail: { fours: 2 },
  },
  {
    id: 'B6-3 Single straight four _BBBB_',
    size: 15,
    blacks: [[7, 5], [7, 6], [7, 8]],
    whites: [],
    move: [7, 7],
    forbidden: false,
  },
  {
    id: 'B6-4 Same-line B_BBB_B (center)',
    size: 15,
    blacks: [[7, 4], [7, 6], [7, 8], [7, 10]],
    whites: [],
    move: [7, 7],
    forbidden: true,
    reason: 'double-four',
    detail: { fours: 2 },
  },
  {
    id: 'B6-5 Same-line B_BBB_B (side)',
    size: 15,
    blacks: [[7, 4], [7, 7], [7, 8], [7, 10]],
    whites: [],
    move: [7, 6],
    forbidden: true,
    reason: 'double-four',
    detail: { fours: 2 },
  },
  {
    id: 'B6-6 Same-line BB_BB_BB',
    size: 15,
    blacks: [[7, 4], [7, 5], [7, 8], [7, 10], [7, 11]],
    whites: [],
    move: [7, 7],
    forbidden: true,
    reason: 'double-four',
    detail: { fours: 2 },
  },
  {
    id: 'B6-7 Same-line BBB_B_BBB',
    size: 15,
    blacks: [[7, 3], [7, 4], [7, 5], [7, 9], [7, 10], [7, 11]],
    whites: [],
    move: [7, 7],
    forbidden: true,
    reason: 'double-four',
    detail: { fours: 2 },
  },
  {
    id: 'B6-8 Overline-adjacent false 4 + 1 real 4',
    size: 15,
    blacks: [[7, 2], [7, 4], [7, 5], [7, 6], [7, 9], [4, 7], [5, 7], [6, 7]],
    whites: [[3, 7]],
    move: [7, 7],
    forbidden: false,
  },
  {
    id: 'B6-9 Legal 4-3',
    size: 15,
    blacks: [[7, 4], [7, 5], [7, 6], [5, 7], [6, 7]],
    whites: [[7, 3]],
    move: [7, 7],
    forbidden: false,
  },
  {
    id: 'B6-10 Forbidden 4-4-3',
    size: 15,
    blacks: [[7, 4], [7, 5], [7, 6], [4, 7], [5, 7], [6, 7], [5, 5], [6, 6]],
    whites: [[7, 3], [3, 7]],
    move: [7, 7],
    forbidden: true,
    reason: 'double-four',
    detail: { fours: 2, liveThrees: 1 },
  },
  // B7: double-three
  {
    id: 'B7-1 Consecutive 3-3',
    size: 15,
    blacks: [[7, 5], [7, 6], [5, 7], [6, 7]],
    whites: [],
    move: [7, 7],
    forbidden: true,
    reason: 'double-three',
    detail: { liveThrees: 2 },
  },
  {
    id: 'B7-2 Consecutive + jump _B_BB_ 3-3',
    size: 15,
    blacks: [[7, 5], [7, 6], [4, 7], [6, 7]],
    whites: [],
    move: [7, 7],
    forbidden: true,
    reason: 'double-three',
    detail: { liveThrees: 2 },
  },
  {
    id: 'B7-3 Two jump threes 3-3',
    size: 15,
    blacks: [[7, 4], [7, 6], [5, 5], [8, 8]],
    whites: [],
    move: [7, 7],
    forbidden: true,
    reason: 'double-three',
    detail: { liveThrees: 2 },
  },
  {
    id: 'B7-4 Forbidden 4-3-3',
    size: 15,
    blacks: [[7, 4], [7, 5], [7, 6], [5, 7], [6, 7], [5, 5], [6, 6]],
    whites: [[7, 3]],
    move: [7, 7],
    forbidden: true,
    reason: 'double-three',
    detail: { fours: 1, liveThrees: 2 },
  },
  {
    id: 'B7-5 One live + one blocked three',
    size: 15,
    blacks: [[7, 5], [7, 6], [5, 7], [6, 7]],
    whites: [[4, 7]],
    move: [7, 7],
    forbidden: false,
  },
  {
    id: 'B7-6 Edge blocks live three (11x11)',
    size: 11,
    blacks: [[0, 5], [0, 6], [1, 7], [2, 7]],
    whites: [],
    move: [0, 7],
    forbidden: false,
  },
  // B8: recursive false live-three exclusion
  {
    id: 'B8-1 False 3 via overline at p=(6,7)',
    size: 15,
    blacks: [[7, 5], [7, 6], [5, 7], [8, 7], [6, 2], [6, 3], [6, 4], [6, 5], [6, 6]],
    whites: [],
    move: [7, 7],
    forbidden: false,
  },
  {
    id: 'B8-2 False 3 via 4-4 at p=(6,7)',
    size: 15,
    blacks: [[7, 5], [7, 6], [5, 7], [8, 7], [6, 4], [6, 5], [6, 6]],
    whites: [[6, 3]],
    move: [7, 7],
    forbidden: false,
  },
  {
    id: 'B8-3 False 3 via 4-3-3 at p=(6,7)',
    size: 15,
    blacks: [[7, 5], [7, 6], [5, 7], [8, 7], [6, 5], [6, 6], [4, 5], [5, 6]],
    whites: [],
    move: [7, 7],
    forbidden: false,
  },
  {
    id: 'B8-4 Partial false 3 (1 end foul, 1 legal)',
    size: 15,
    blacks: [[7, 5], [7, 6], [5, 7], [6, 7], [4, 4], [4, 5], [4, 6]],
    whites: [[4, 3]],
    move: [7, 7],
    forbidden: true,
    reason: 'double-three',
    detail: { liveThrees: 2 },
  },
  {
    id: 'B8-5a Depth-2 recursion (true 3-3)',
    size: 15,
    blacks: [
      [7, 8], [7, 9], [5, 7], [8, 7], [4, 9], [5, 8],
      [6, 4], [6, 6], [3, 5], [4, 5], [5, 5],
    ],
    whites: [[2, 5], [8, 8]],
    move: [7, 7],
    forbidden: true,
    reason: 'double-three',
    detail: { liveThrees: 2 },
  },
  {
    id: 'B8-5b Depth-2 toggle (remove col 5 stones)',
    size: 15,
    blacks: [[7, 8], [7, 9], [5, 7], [8, 7], [4, 9], [5, 8], [6, 4], [6, 6]],
    whites: [[8, 8]],
    move: [7, 7],
    forbidden: false,
  },
  {
    id: 'B8-6 False 3 via same-line B_BBB_B at p=(6,7)',
    size: 15,
    blacks: [[7, 5], [7, 6], [5, 7], [8, 7], [6, 4], [6, 6], [6, 8], [6, 10]],
    whites: [],
    move: [7, 7],
    forbidden: false,
  },
];

describe('B4–B9: exact Renju forbidden-move rules', () => {
  for (const tc of RENJU_MATRICES) {
    it(`${tc.id}`, () => {
      const board = makeBoard(tc.size, tc.blacks, tc.whites);
      const snapshot = board.cells.slice();
      const [mr, mc] = tc.move;
      const res = checkForbidden(board, mr, mc);

      expect(board.cells).toEqual(snapshot);
      expect(res.forbidden).toBe(tc.forbidden);
      if (tc.forbidden && res.forbidden) {
        expect(res.reason).toBe(tc.reason);
        if (tc.detail?.fours !== undefined) {
          expect(res.detail.fours).toBe(tc.detail.fours);
        }
        if (tc.detail?.liveThrees !== undefined) {
          expect(res.detail.liveThrees).toBe(tc.detail.liveThrees);
        }
        if (tc.detail?.maxRun !== undefined) {
          expect(res.detail.maxRun).toBe(tc.detail.maxRun);
        }
      }

      if (tc.id.startsWith('B4-1')) {
        const after = cloneBoard(board);
        after.cells[toIndex(tc.size, mr, mc)] = CELL_BLACK;
        expect(checkWinAt(after, mr, mc, 'black', 'renju')?.winner).toBe('black');
      }
    });
  }

  it('treats literal 7-cell BB_B_BB as legal (0 fours, distinct from 8-cell BB_BB_BB)', () => {
    const board = makeBoard(15, [[7, 4], [7, 5], [7, 9], [7, 10]]);
    expect(checkForbidden(board, 7, 7)).toEqual({ forbidden: false });
    expect(detectThreatsAt(board, 7, 7, 'black', 'renju').fours).toBe(0);
  });

  it('returns legal for out-of-bounds or occupied cells passed to checkForbidden', () => {
    const board = makeBoard(15, [[7, 7]]);
    expect(checkForbidden(board, -1, 7)).toEqual({ forbidden: false });
    expect(checkForbidden(board, 7, 7)).toEqual({ forbidden: false });
  });

  it('B9: exempts White from overline, double-four, and double-three', () => {
    const overline = makeBoard(15, [], [[7, 4], [7, 5], [7, 6], [7, 8], [7, 9]]);
    expect(validateMove(overline, 7, 7, 'white', 'renju')).toEqual({ valid: true });
    overline.cells[toIndex(15, 7, 7)] = CELL_WHITE;
    expect(checkWinAt(overline, 7, 7, 'white', 'renju')?.winner).toBe('white');

    const fourFour = makeBoard(15, [[7, 3], [3, 7]], [[7, 4], [7, 5], [7, 6], [4, 7], [5, 7], [6, 7]]);
    expect(validateMove(fourFour, 7, 7, 'white', 'renju')).toEqual({ valid: true });

    const threeThree = makeBoard(15, [], [[7, 5], [7, 6], [5, 7], [6, 7]]);
    expect(validateMove(threeThree, 7, 7, 'white', 'renju')).toEqual({ valid: true });
  });
});
