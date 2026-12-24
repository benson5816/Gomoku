import { describe, expect, it, vi } from 'vitest';
import { computeBestMove, computeHint, findVCF } from '../../src/engine/ai';
import {
  detectThreatsAt,
  evaluateBoard,
  getImmediateWinIndicesRaw,
  getMakeFivePointsAfterMove,
  scoreMoveAtRaw,
} from '../../src/engine/evaluator';
import { checkForbidden } from '../../src/engine/renju';
import { checkWinAt, cloneBoard, createBoard, oppositeColor, toIndex, validateMove } from '../../src/engine/rules';
import {
  CELL_BLACK,
  CELL_EMPTY,
  CELL_WHITE,
  COLOR_TO_CELL,
  DIFFICULTY_BOARD_SIZE,
} from '../../src/engine/types';
import type { AiResponse, Board, BoardSize, Color, Coord, Difficulty, RuleMode } from '../../src/engine/types';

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

function makeSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function isInList(coord: Coord | null, allowed: ReadonlyArray<readonly [number, number]>): boolean {
  return coord !== null && allowed.some(([r, c]) => coord.row === r && coord.col === c);
}

function verifyVcfPv(board: Board, attacker: Color, ruleMode: RuleMode, pv: readonly Coord[]): void {
  const sim = cloneBoard(board);
  const defender = oppositeColor(attacker);

  for (let i = 0; i < pv.length; i++) {
    const move = pv[i];
    const side = i % 2 === 0 ? attacker : defender;
    expect(validateMove(sim, move.row, move.col, side, ruleMode)).toEqual({ valid: true });
    sim.cells[toIndex(sim.size, move.row, move.col)] = COLOR_TO_CELL[side];

    if (i % 2 === 0) {
      if (i < pv.length - 1) {
        const fivePts = getMakeFivePointsAfterMove(sim, move.row, move.col, attacker, ruleMode);
        expect(fivePts).toHaveLength(1);
        expect(fivePts[0]).toEqual(pv[i + 1]);
      } else {
        const win = checkWinAt(sim, move.row, move.col, attacker, ruleMode);
        const fivePts = getMakeFivePointsAfterMove(sim, move.row, move.col, attacker, ruleMode);
        const isForcedFoul =
          fivePts.length === 1 &&
          defender === 'black' &&
          ruleMode === 'renju' &&
          checkForbidden(sim, fivePts[0].row, fivePts[0].col).forbidden;
        expect(win !== null || fivePts.length >= 2 || isForcedFoul).toBe(true);
      }
    }
  }
}

describe('C1–C5: AI search, VCF puzzles, Renju legality, and Worker protocol', () => {
  it('C1: maps difficulties to fixed board sizes', () => {
    expect(DIFFICULTY_BOARD_SIZE).toEqual({
      beginner: 11,
      easy: 11,
      advanced: 15,
      master: 15,
    });
  });

  it('opens at center tengen on empty boards', () => {
    expect(
      computeBestMove(createBoard(11), { difficulty: 'beginner', ruleMode: 'freestyle', color: 'black' }).move,
    ).toEqual({ row: 5, col: 5 });
    expect(
      computeBestMove(createBoard(15), { difficulty: 'master', ruleMode: 'renju', color: 'black' }).move,
    ).toEqual({ row: 7, col: 7 });
  });

  it('does not score Renju Black overlines as five or open-four', () => {
    const blackSix = makeBoard(15, [[7, 3], [7, 4], [7, 5], [7, 6], [7, 7], [7, 8]]);
    expect(evaluateBoard(blackSix, 'black', 'renju')).toBeLessThan(1_000_000);
    expect(evaluateBoard(blackSix, 'black', 'freestyle')).toBe(10_000_000);

    const whiteSix = makeBoard(15, [], [[7, 3], [7, 4], [7, 5], [7, 6], [7, 7], [7, 8]]);
    expect(evaluateBoard(whiteSix, 'white', 'renju')).toBe(10_000_000);
  });

  it('C2: all 4 difficulties take immediate win-1; easy/advanced/master block 4; beginner blocks ~80%', () => {
    const winBoard = makeBoard(11, [[5, 3], [5, 4], [5, 5], [5, 6]], [[4, 3], [4, 4], [4, 5], [6, 3]]);
    const blockBoard = makeBoard(11, [[4, 3], [4, 4], [4, 5], [6, 3]], [[5, 3], [5, 4], [5, 5], [5, 6]]);
    const difficulties: Difficulty[] = ['beginner', 'easy', 'advanced', 'master'];

    for (const difficulty of difficulties) {
      const winRes = computeBestMove(winBoard, {
        difficulty,
        ruleMode: 'freestyle',
        color: 'black',
        rng: makeSeededRng(7),
      });
      expect(isInList(winRes.move, [[5, 2], [5, 7]])).toBe(true);

      if (difficulty !== 'beginner') {
        const blockRes = computeBestMove(blockBoard, {
          difficulty,
          ruleMode: 'freestyle',
          color: 'black',
          rng: makeSeededRng(7),
        });
        expect(isInList(blockRes.move, [[5, 2], [5, 7]])).toBe(true);
      }
    }

    let blocked = 0;
    for (let i = 0; i < 100; i++) {
      const rVal = i / 100;
      const res = computeBestMove(blockBoard, {
        difficulty: 'beginner',
        ruleMode: 'freestyle',
        color: 'black',
        rng: () => rVal,
      });
      if (isInList(res.move, [[5, 2], [5, 7]])) blocked += 1;
    }
    expect(blocked).toBe(80);
  });

  it('C3: beginner shows varied legal moves across deterministic PRNG seeds', () => {
    const board = makeBoard(11, [[5, 5]], [[4, 5]]);
    const seen = new Set<string>();
    for (let seed = 1; seed <= 30; seed++) {
      const res = computeBestMove(board, {
        difficulty: 'beginner',
        ruleMode: 'freestyle',
        color: 'black',
        rng: makeSeededRng(seed),
      });
      expect(res.move).not.toBeNull();
      seen.add(`${res.move?.row},${res.move?.col}`);
    }
    expect(seen.size).toBeGreaterThanOrEqual(3);
  });

  it('C3: solves VCF-1 (depth 3, Black) and rejects depth 2', () => {
    const board = makeBoard(
      15,
      [[7, 4], [4, 5], [5, 5], [6, 5], [8, 6], [9, 6], [10, 6]],
      [[3, 5], [11, 6], [6, 3]],
    );
    expect(findVCF(board, 'black', 2, 'renju')).toBeNull();
    const pv = findVCF(board, 'black', 3, 'renju');
    expect(pv).not.toBeNull();
    if (pv) {
      expect(isInList(pv[0], [[7, 5], [7, 6]])).toBe(true);
      verifyVcfPv(board, 'black', 'renju', pv);
    }

    expect(
      isInList(
        computeBestMove(board, { difficulty: 'advanced', ruleMode: 'renju', color: 'black' }).move,
        [[7, 5], [7, 6]],
      ),
    ).toBe(true);
    expect(
      isInList(
        computeBestMove(board, { difficulty: 'master', ruleMode: 'renju', color: 'black' }).move,
        [[7, 5], [7, 6]],
      ),
    ).toBe(true);
  });

  it('C3: solves VCF-2 (depth 4, White) and rejects depth 3', () => {
    const board = makeBoard(
      15,
      [[3, 5], [12, 6], [2, 7], [12, 13]],
      [[4, 5], [5, 5], [6, 5], [9, 6], [10, 6], [11, 6], [3, 7], [4, 7], [5, 7], [9, 10], [10, 11], [11, 12]],
    );
    const validFirst: ReadonlyArray<readonly [number, number]> = [
      [6, 7], [7, 5], [7, 6], [7, 7], [7, 8], [8, 5],
    ];
    expect(findVCF(board, 'white', 3, 'renju')).toBeNull();
    const pv = findVCF(board, 'white', 4, 'renju');
    expect(pv).not.toBeNull();
    if (pv) {
      expect(isInList(pv[0], validFirst)).toBe(true);
      verifyVcfPv(board, 'white', 'renju', pv);
    }
    expect(
      isInList(
        computeBestMove(board, { difficulty: 'advanced', ruleMode: 'renju', color: 'white' }).move,
        validFirst,
      ),
    ).toBe(true);
    expect(
      isInList(
        computeBestMove(board, { difficulty: 'master', ruleMode: 'renju', color: 'white' }).move,
        validFirst,
      ),
    ).toBe(true);
  });

  it('C3: VCF-3 returns null at depth 6 and is solved at depth 12 and by master', () => {
    const board = makeBoard(
      15,
      [[5, 0], [3, 5], [10, 1], [12, 6], [4, 12], [2, 7], [12, 13], [3, 8], [8, 7], [5, 8], [6, 8], [6, 6], [6, 4], [9, 4]],
      [[5, 1], [5, 2], [5, 3], [4, 5], [6, 5], [10, 2], [10, 3], [10, 4], [9, 6], [11, 6], [4, 9], [4, 10], [4, 11], [3, 7], [5, 7], [9, 10], [10, 11], [11, 12]],
    );
    const validFirst: ReadonlyArray<readonly [number, number]> = [
      [4, 8], [5, 5], [8, 9], [10, 6],
    ];
    expect(findVCF(board, 'white', 6, 'renju', { timeBudgetMs: 1000, maxNodes: 100_000 })).toBeNull();

    const pv = findVCF(board, 'white', 12, 'renju', { timeBudgetMs: 350, maxNodes: 25_000 });
    expect(pv).not.toBeNull();
    if (pv) {
      expect(isInList(pv[0], validFirst)).toBe(true);
      verifyVcfPv(board, 'white', 'renju', pv);
    }

    const advRes = computeBestMove(board, { difficulty: 'advanced', ruleMode: 'renju', color: 'white' });
    expect(advRes.vcfFound).not.toBe(true);

    const masterRes = computeBestMove(board, { difficulty: 'master', ruleMode: 'renju', color: 'white' });
    expect(masterRes.vcfFound).toBe(true);
    expect(isInList(masterRes.move, validFirst)).toBe(true);
  });

  it('C3/C4: VCF-4 avoids Renju 4-4 trap (7,7) while taking (7,7) in freestyle', () => {
    const board = makeBoard(
      15,
      [[7, 4], [7, 5], [7, 6], [4, 7], [5, 7], [6, 7], [10, 5], [10, 6], [10, 7], [8, 8], [9, 8]],
      [[7, 3], [3, 7], [10, 4]],
    );
    const validRenju: ReadonlyArray<readonly [number, number]> = [
      [7, 8], [8, 7], [10, 8],
    ];
    expect(checkForbidden(board, 7, 7).forbidden).toBe(true);

    for (const difficulty of ['advanced', 'master'] as const) {
      const res = computeBestMove(board, { difficulty, ruleMode: 'renju', color: 'black' });
      expect(res.move).not.toEqual({ row: 7, col: 7 });
      expect(isInList(res.move, validRenju)).toBe(true);
    }

    const freestyleRes = computeBestMove(board, {
      difficulty: 'advanced',
      ruleMode: 'freestyle',
      color: 'black',
    });
    expect(freestyleRes.move).toEqual({ row: 7, col: 7 });
  });

  it('handles defender counter-four threats cleanly inside findVCF', () => {
    // White has a simple four at row 4 forcing Black to play (4,8), which creates no Black four.
    const board = makeBoard(
      15,
      [[4, 3], [7, 4], [7, 5], [7, 6]],
      [[4, 4], [4, 5], [4, 6], [4, 7]],
    );
    expect(findVCF(board, 'black', 3, 'renju')).toBeNull();
  });

  it('C3: easy, advanced, and master defend straight and jump live threes', () => {
    const straightThree = makeBoard(15, [[7, 6], [7, 7], [7, 8]], [[4, 4], [4, 5], [10, 10]]);
    const jumpThree = makeBoard(15, [[7, 5], [7, 7], [7, 8]], [[4, 4], [4, 5], [10, 10]]);

    for (const difficulty of ['easy', 'advanced', 'master'] as const) {
      const s = computeBestMove(straightThree, {
        difficulty,
        ruleMode: 'renju',
        color: 'white',
        rng: makeSeededRng(42),
      });
      expect(isInList(s.move, [[7, 5], [7, 9]])).toBe(true);

      const j = computeBestMove(jumpThree, {
        difficulty,
        ruleMode: 'renju',
        color: 'white',
        rng: makeSeededRng(42),
      });
      expect(isInList(j.move, [[7, 4], [7, 6], [7, 9]])).toBe(true);
    }
  });

  it('C4: never returns forbidden moves for Black AI or Hint, detects White forced-foul VCF, and handles all-forbidden endgame', () => {
    const forcedFoul = makeBoard(
      15,
      [[7, 2], [4, 7], [5, 7], [6, 7], [4, 4], [5, 5], [6, 6]],
      [[7, 3], [7, 4], [7, 5], [7, 6], [3, 7], [3, 3]],
    );
    expect(checkForbidden(forcedFoul, 7, 7).forbidden).toBe(true);

    for (const difficulty of ['beginner', 'easy', 'advanced', 'master'] as const) {
      const res = computeBestMove(forcedFoul, {
        difficulty,
        ruleMode: 'renju',
        color: 'black',
        rng: makeSeededRng(1),
      });
      expect(res.move).not.toBeNull();
      expect(res.move).not.toEqual({ row: 7, col: 7 });
      if (res.move) {
        expect(checkForbidden(forcedFoul, res.move.row, res.move.col).forbidden).toBe(false);
      }
    }

    const hint = computeHint(forcedFoul, { difficulty: 'master', ruleMode: 'renju', color: 'black' });
    expect(hint.move).not.toBeNull();
    expect(hint.move).not.toEqual({ row: 7, col: 7 });

    const bijinBoard = makeBoard(
      15,
      [[7, 2], [4, 7], [5, 7], [6, 7], [4, 4], [5, 5], [6, 6]],
      [[7, 3], [7, 4], [7, 5], [3, 7], [3, 3]],
    );
    const bijinPv = findVCF(bijinBoard, 'white', 2, 'renju');
    expect(bijinPv).not.toBeNull();
    if (bijinPv) {
      expect(bijinPv[0]).toEqual({ row: 7, col: 6 });
      verifyVcfPv(bijinBoard, 'white', 'renju', bijinPv);
    }

    const allFoul = createBoard(11);
    for (let r = 0; r < 11; r++) {
      for (let c = 0; c < 11; c++) {
        if (r === 5 && c === 5) continue;
        allFoul.cells[toIndex(11, r, c)] = (Math.floor(r / 2) + c) % 2 === 0 ? CELL_BLACK : CELL_WHITE;
      }
    }
    for (const c of [2, 3, 4, 6, 7]) allFoul.cells[toIndex(11, 5, c)] = CELL_BLACK;
    allFoul.cells[toIndex(11, 5, 5)] = CELL_EMPTY;
    expect(checkForbidden(allFoul, 5, 5).forbidden).toBe(true);

    const noLegal = computeBestMove(allFoul, { difficulty: 'master', ruleMode: 'renju', color: 'black' });
    expect(noLegal.move).toBeNull();
    expect(noLegal.noLegalMoves).toBe(true);

    const noLegalHint = computeHint(allFoul, { difficulty: 'master', ruleMode: 'renju', color: 'black' });
    expect(noLegalHint.move).toBeNull();
    expect(noLegalHint.reason).toBe('no-legal-move');
  });

  it('reports accurate HintReason values for win, block, vcf, and best', () => {
    const winBoard = makeBoard(11, [[5, 3], [5, 4], [5, 5], [5, 6]], [[4, 3], [4, 4]]);
    expect(computeHint(winBoard, { difficulty: 'beginner', ruleMode: 'freestyle', color: 'black' }).reason).toBe('win');

    const blockBoard = makeBoard(11, [[4, 3], [4, 4]], [[5, 3], [5, 4], [5, 5], [5, 6]]);
    expect(computeHint(blockBoard, { difficulty: 'beginner', ruleMode: 'freestyle', color: 'black' }).reason).toBe('block');

    const vcfBoard = makeBoard(
      15,
      [[7, 4], [4, 5], [5, 5], [6, 5], [8, 6], [9, 6], [10, 6]],
      [[3, 5], [11, 6], [6, 3]],
    );
    expect(computeHint(vcfBoard, { difficulty: 'advanced', ruleMode: 'renju', color: 'black' }).reason).toBe('vcf');

    expect(computeHint(createBoard(15), { difficulty: 'easy', ruleMode: 'renju', color: 'black' }).reason).toBe('best');
  });

  it('returns the last completed depth when iterative deepening hits a tight deadline', () => {
    const mid = makeBoard(
      15,
      [[7, 7], [6, 6], [8, 5], [7, 5], [9, 6]],
      [[6, 7], [7, 6], [8, 7], [5, 5], [9, 5]],
    );
    const res = computeBestMove(mid, {
      difficulty: 'master',
      ruleMode: 'renju',
      color: 'black',
      timeBudgetMs: 1,
    });
    expect(res.move).not.toBeNull();
    expect(res.depth).toBeGreaterThanOrEqual(1);
    if (res.move) {
      expect(checkForbidden(mid, res.move.row, res.move.col).forbidden).toBe(false);
    }
  });

  it('C5: aiWorker handles compute, cancel, staleness, pruning, and errors', async () => {
    vi.resetModules();
    const posted: AiResponse[] = [];
    const mockScope = {
      onmessage: null as ((event: { data: unknown }) => void) | null,
      postMessage: (msg: AiResponse) => {
        posted.push(msg);
      },
    };
    const prevSelf = (globalThis as { self?: unknown }).self;
    (globalThis as { self?: unknown }).self = mockScope;

    try {
      await import('../../src/engine/aiWorker');
      expect(typeof mockScope.onmessage).toBe('function');

      mockScope.onmessage?.({ data: { type: 'cancel', requestId: 1 } });
      mockScope.onmessage?.({
        data: {
          type: 'compute',
          requestId: 1,
          kind: 'move',
          boardSize: 11,
          cells: new Uint8Array(121),
          ruleMode: 'freestyle',
          color: 'black',
          difficulty: 'easy',
        },
      });
      expect(posted[0]).toEqual({ type: 'cancelled', requestId: 1 });

      mockScope.onmessage?.({
        data: {
          type: 'compute',
          requestId: 5,
          kind: 'hint',
          boardSize: 15,
          cells: new Uint8Array(225),
          ruleMode: 'renju',
          color: 'black',
          difficulty: 'advanced',
        },
      });
      expect(posted[1].type).toBe('result');
      if (posted[1].type === 'result') {
        expect(posted[1].requestId).toBe(5);
        expect(posted[1].kind).toBe('hint');
        expect(posted[1].result.move).toEqual({ row: 7, col: 7 });
      }

      // Stale request older than latestRequestId (5)
      mockScope.onmessage?.({
        data: {
          type: 'compute',
          requestId: 3,
          kind: 'move',
          boardSize: 11,
          cells: new Uint8Array(121),
          ruleMode: 'freestyle',
          color: 'black',
          difficulty: 'easy',
        },
      });
      expect(posted[2]).toEqual({ type: 'cancelled', requestId: 3 });

      // Invalid buffer triggers error response
      mockScope.onmessage?.({
        data: {
          type: 'compute',
          requestId: 6,
          kind: 'move',
          boardSize: 11,
          cells: new Uint8Array(10),
          ruleMode: 'freestyle',
          color: 'black',
          difficulty: 'easy',
        },
      });
      expect(posted[3].type).toBe('error');
      expect(posted[3].requestId).toBe(6);

      // Pruning > 64 cancelled IDs evicts oldest (100) while keeping newest (179)
      for (let id = 100; id < 180; id++) {
        mockScope.onmessage?.({ data: { type: 'cancel', requestId: id } });
      }
      mockScope.onmessage?.({
        data: {
          type: 'compute',
          requestId: 100,
          kind: 'move',
          boardSize: 11,
          cells: new Uint8Array(121),
          ruleMode: 'freestyle',
          color: 'black',
          difficulty: 'beginner',
        },
      });
      expect(posted[4].type).toBe('result');
      expect(posted[4].requestId).toBe(100);

      mockScope.onmessage?.({
        data: {
          type: 'compute',
          requestId: 179,
          kind: 'move',
          boardSize: 11,
          cells: new Uint8Array(121),
          ruleMode: 'freestyle',
          color: 'black',
          difficulty: 'beginner',
        },
      });
      expect(posted[5]).toEqual({ type: 'cancelled', requestId: 179 });
    } finally {
      if (prevSelf === undefined) {
        delete (globalThis as { self?: unknown }).self;
      } else {
        (globalThis as { self?: unknown }).self = prevSelf;
      }
    }
  });

  it('keeps easy-mode jitter moves within threshold using exact depth-2 scores on trial 40 and trial 12', () => {
    const exactFreestyleD2 = (board: Board, color: Color, move: Coord): number => {
      const sim = cloneBoard(board);
      const myCell = COLOR_TO_CELL[color];
      const oppColor = oppositeColor(color);
      const oppCell = COLOR_TO_CELL[oppColor];
      sim.cells[toIndex(board.size, move.row, move.col)] = myCell;

      const wins: number[] = [];
      if (getImmediateWinIndicesRaw(sim.cells, board.size, oppCell, false, wins) > 0) {
        return -9_999_998;
      }

      const occupied: number[] = [];
      for (let i = 0; i < sim.cells.length; i++) {
        if (sim.cells[i] !== CELL_EMPTY) occupied.push(i);
      }
      const cands: Array<{ idx: number; s: number }> = [];
      for (let r = 0; r < board.size; r++) {
        for (let c = 0; c < board.size; c++) {
          const idx = toIndex(board.size, r, c);
          if (sim.cells[idx] !== CELL_EMPTY) continue;
          let near = false;
          for (let i = 0; i < occupied.length; i++) {
            const or = Math.floor(occupied[i] / board.size);
            const oc = occupied[i] % board.size;
            if (Math.abs(r - or) <= 2 && Math.abs(c - oc) <= 2) {
              near = true;
              break;
            }
          }
          if (!near) continue;
          cands.push({ idx, s: scoreMoveAtRaw(sim.cells, board.size, r, c, oppColor, 'freestyle') });
        }
      }
      cands.sort((a, b) => b.s - a.s);
      const top16 = cands.slice(0, 16);

      let minScore = Number.POSITIVE_INFINITY;
      for (const cand of top16) {
        sim.cells[cand.idx] = oppCell;
        const sc =
          getImmediateWinIndicesRaw(sim.cells, board.size, myCell, false, wins) > 0
            ? 9_999_998
            : evaluateBoard(sim, color, 'freestyle');
        sim.cells[cand.idx] = CELL_EMPTY;
        if (sc < minScore) minScore = sc;
      }
      return minScore;
    };

    const cases: Array<{ board: Board; color: Color }> = [
      {
        // Challenger trial 40: previously picked (6,4)/(3,9) at -415k due to unsorted lastMoveScores.
        board: makeBoard(
          11,
          [[3, 8], [3, 7], [7, 8], [7, 4], [6, 5]],
          [[8, 2], [7, 2], [8, 5], [3, 3]],
        ),
        color: 'white',
      },
      {
        // Trial 12: previously picked (8,6) at -401k because alpha-beta root narrowing returned -1230 bound.
        board: makeBoard(
          11,
          [[2, 4], [4, 3], [4, 6], [7, 6], [8, 3], [8, 5]],
          [[2, 6], [5, 3], [6, 3], [6, 4], [6, 7], [8, 8]],
        ),
        color: 'black',
      },
    ];

    const rngSamples = [0, 0.05, 0.1, 0.25, 0.4, 0.5, 0.65, 0.75, 0.9, 0.99];
    for (const tc of cases) {
      const baseline = computeBestMove(tc.board, {
        difficulty: 'easy',
        ruleMode: 'freestyle',
        color: tc.color,
        rng: () => 0,
      });
      expect(baseline.move).not.toBeNull();
      const threshold = baseline.score - Math.max(250, Math.abs(baseline.score) * 0.05);

      for (const r of rngSamples) {
        const picked = computeBestMove(tc.board, {
          difficulty: 'easy',
          ruleMode: 'freestyle',
          color: tc.color,
          rng: () => r,
        });
        expect(picked.move).not.toBeNull();
        expect(picked.score).toBe(baseline.score);
        if (picked.move) {
          const d2 = exactFreestyleD2(tc.board, tc.color, picked.move);
          expect(d2).toBeGreaterThanOrEqual(threshold - 1);
        }
      }
    }
  });

  it('detectThreatsAt excludes recursive false live threes and ignores unrelated runs without clipping', () => {
    const b81 = makeBoard(15, [[7, 5], [7, 6], [5, 7], [8, 7], [6, 2], [6, 3], [6, 4], [6, 5], [6, 6]]);
    const snap81 = b81.cells.slice();
    const t81 = detectThreatsAt(b81, 7, 7, 'black', 'renju');
    expect(b81.cells).toEqual(snap81);
    expect(t81.isDoubleThree).toBe(false);
    expect(t81.liveThrees).toBe(1);
    expect(t81.fours).toBe(0);

    const b82 = makeBoard(
      15,
      [[7, 5], [7, 6], [5, 7], [8, 7], [6, 4], [6, 5], [6, 6]],
      [[6, 3]],
    );
    const t82 = detectThreatsAt(b82, 7, 7, 'black', 'renju');
    expect(t82.isDoubleThree).toBe(false);
    expect(t82.liveThrees).toBe(1);
    expect(t82.fours).toBe(0);

    const bClip = makeBoard(15, [[7, 1], [7, 2], [7, 3], [7, 4]], [[7, 0]]);
    const tClip = detectThreatsAt(bClip, 7, 7, 'black', 'renju');
    expect(tClip.liveThrees).toBe(0);
    expect(tClip.fours).toBe(0);
    expect(tClip.isDoubleThree).toBe(false);

    const bCutCheck = makeBoard(
      15,
      [[7, 1], [7, 2], [7, 3], [7, 4], [7, 10], [7, 11], [5, 7], [6, 7]],
    );
    const tCut = detectThreatsAt(bCutCheck, 7, 7, 'black', 'renju');
    expect(tCut.liveThrees).toBe(1);
    expect(tCut.fours).toBe(0);
    expect(tCut.isDoubleThree).toBe(false);

    // Freestyle unrelated live three on the same row must not be attributed to (7, 7).
    const unrelated = makeBoard(15, [[7, 1], [7, 2], [7, 3]]);
    const tUnrelated = detectThreatsAt(unrelated, 7, 7, 'black', 'freestyle');
    expect(tUnrelated.liveThrees).toBe(0);
    expect(tUnrelated.fours).toBe(0);
  });

  it('C5: aiWorker guards malformed payloads, invalid requestIds/boardSizes, and refreshes LRU cancel order', async () => {
    vi.resetModules();
    const posted: AiResponse[] = [];
    const mockScope = {
      onmessage: null as ((event: { data: unknown }) => void) | null,
      postMessage: (msg: AiResponse) => {
        posted.push(msg);
      },
    };
    const prevSelf = (globalThis as { self?: unknown }).self;
    (globalThis as { self?: unknown }).self = mockScope;

    try {
      await import('../../src/engine/aiWorker');

      // Malformed non-object / unknown messages must not throw or post responses.
      mockScope.onmessage?.({ data: null });
      mockScope.onmessage?.({ data: undefined });
      mockScope.onmessage?.({ data: 'not-an-object' });
      mockScope.onmessage?.({ data: { type: 'unknown', requestId: 1 } });
      mockScope.onmessage?.({ data: { type: 'cancel', requestId: Number.NaN } });
      mockScope.onmessage?.({ data: { type: 'cancel', requestId: -5 } });
      expect(posted.length).toBe(0);

      // Invalid boardSizes and requestId return error responses without corrupting latestRequestId.
      mockScope.onmessage?.({
        data: {
          type: 'compute',
          requestId: 300,
          kind: 'move',
          boardSize: 0,
          cells: new Uint8Array(0),
          ruleMode: 'freestyle',
          color: 'black',
          difficulty: 'easy',
        },
      });
      expect(posted[0].type).toBe('error');
      expect(posted[0].requestId).toBe(300);

      mockScope.onmessage?.({
        data: {
          type: 'compute',
          requestId: 301,
          kind: 'move',
          boardSize: 7,
          cells: new Uint8Array(49),
          ruleMode: 'freestyle',
          color: 'black',
          difficulty: 'easy',
        },
      });
      expect(posted[1].type).toBe('error');
      expect(posted[1].requestId).toBe(301);

      mockScope.onmessage?.({
        data: {
          type: 'compute',
          requestId: Number.NaN,
          kind: 'move',
          boardSize: 11,
          cells: new Uint8Array(121),
          ruleMode: 'freestyle',
          color: 'black',
          difficulty: 'easy',
        },
      });
      expect(posted[2].type).toBe('error');
      expect(Number.isNaN(posted[2].requestId)).toBe(true);

      // Invalid enum fields and timeBudgetMs return error responses.
      mockScope.onmessage?.({
        data: {
          type: 'compute',
          requestId: 302,
          kind: 'move',
          boardSize: 11,
          cells: new Uint8Array(121),
          ruleMode: 'invalid',
          color: 'black',
          difficulty: 'easy',
        },
      });
      expect(posted[3].type).toBe('error');
      expect(posted[3].requestId).toBe(302);

      // LRU refresh: cancel 200..263 (full 64), re-cancel 200, then cancel 264 -> 201 evicted, 200 retained.
      for (let id = 200; id < 264; id++) {
        mockScope.onmessage?.({ data: { type: 'cancel', requestId: id } });
      }
      mockScope.onmessage?.({ data: { type: 'cancel', requestId: 200 } });
      mockScope.onmessage?.({ data: { type: 'cancel', requestId: 264 } });

      mockScope.onmessage?.({
        data: {
          type: 'compute',
          requestId: 200,
          kind: 'move',
          boardSize: 11,
          cells: new Uint8Array(121),
          ruleMode: 'freestyle',
          color: 'black',
          difficulty: 'beginner',
        },
      });
      expect(posted[4]).toEqual({ type: 'cancelled', requestId: 200 });

      mockScope.onmessage?.({
        data: {
          type: 'compute',
          requestId: 201,
          kind: 'move',
          boardSize: 11,
          cells: new Uint8Array(121),
          ruleMode: 'freestyle',
          color: 'black',
          difficulty: 'beginner',
        },
      });
      expect(posted[5].type).toBe('result');
      expect(posted[5].requestId).toBe(201);
    } finally {
      if (prevSelf === undefined) {
        delete (globalThis as { self?: unknown }).self;
      } else {
        (globalThis as { self?: unknown }).self = prevSelf;
      }
    }
  });
});
