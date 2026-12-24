import {
  WIN_SCORE,
  evaluateBoardRaw,
  getImmediateWinIndicesRaw,
  getMakeFivePointsRaw,
  scoreAxesForStoneRaw,
  scoreMoveAtRaw,
} from './evaluator';
import { checkForbiddenRaw } from './renju';
import { getCenter, oppositeColor } from './rules';
import {
  CELL_BLACK,
  CELL_EMPTY,
  CELL_WHITE,
  COLOR_TO_CELL,
  DIRECTIONS,
} from './types';
import type {
  AiSearchOptions,
  AiSearchResult,
  Board,
  BoardSize,
  Color,
  Coord,
  Difficulty,
  HintReason,
  HintResult,
  RuleMode,
  StoneCell,
} from './types';

export interface VcfOptions {
  readonly timeBudgetMs?: number;
  readonly maxNodes?: number;
  readonly enable43Combo?: boolean;
}

const nowMs = (): number =>
  typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();

const WIN_THRESHOLD = 9_990_000;
const INF_SCORE = 50_000_000;
const TT_SIZE = 1 << 18; // 262,144 entries
const TT_MASK = TT_SIZE - 1;
const TT_EXACT = 0;
const TT_LOWER = 1;
const TT_UPPER = 2;

const MAX_KILLER_PLY = 16;
const ZOBRIST_SEED = 0x5f3759df;

interface ZobristTable {
  readonly blackHi: Uint32Array;
  readonly blackLo: Uint32Array;
  readonly whiteHi: Uint32Array;
  readonly whiteLo: Uint32Array;
  readonly turnHi: number;
  readonly turnLo: number;
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  };
}

const zobristCache: Partial<Record<BoardSize, ZobristTable>> = {};

function getZobristTable(size: BoardSize): ZobristTable {
  const existing = zobristCache[size];
  if (existing !== undefined) return existing;
  const rand = mulberry32((ZOBRIST_SEED ^ size) >>> 0);
  const count = size * size;
  const blackHi = new Uint32Array(count);
  const blackLo = new Uint32Array(count);
  const whiteHi = new Uint32Array(count);
  const whiteLo = new Uint32Array(count);
  for (let i = 0; i < count; i++) {
    blackHi[i] = rand();
    blackLo[i] = rand();
    whiteHi[i] = rand();
    whiteLo[i] = rand();
  }
  const table: ZobristTable = {
    blackHi,
    blackLo,
    whiteHi,
    whiteLo,
    turnHi: rand(),
    turnLo: rand(),
  };
  zobristCache[size] = table;
  return table;
}

function computeBoardHash(
  cells: Uint8Array,
  sideToMove: StoneCell,
  zobrist: ZobristTable,
): { hi: number; lo: number } {
  let hi = 0;
  let lo = 0;
  for (let i = 0; i < cells.length; i++) {
    const val = cells[i];
    if (val === CELL_BLACK) {
      hi = (hi ^ zobrist.blackHi[i]) >>> 0;
      lo = (lo ^ zobrist.blackLo[i]) >>> 0;
    } else if (val === CELL_WHITE) {
      hi = (hi ^ zobrist.whiteHi[i]) >>> 0;
      lo = (lo ^ zobrist.whiteLo[i]) >>> 0;
    }
  }
  if (sideToMove === CELL_WHITE) {
    hi = (hi ^ zobrist.turnHi) >>> 0;
    lo = (lo ^ zobrist.turnLo) >>> 0;
  }
  return { hi, lo };
}

// Reusable flat typed-array transposition table, cleared at the start of each search.
const ttKeysHi = new Uint32Array(TT_SIZE);
const ttKeysLo = new Uint32Array(TT_SIZE);
const ttScores = new Int32Array(TT_SIZE);
const ttDepths = new Int8Array(TT_SIZE);
const ttFlags = new Uint8Array(TT_SIZE);
const ttBestMoves = new Int16Array(TT_SIZE);
ttDepths.fill(-1);

function clearTT(): void {
  ttDepths.fill(-1);
}

function encodeWinScore(score: number, ply: number): number {
  if (score >= WIN_THRESHOLD) return score + ply;
  if (score <= -WIN_THRESHOLD) return score - ply;
  return score;
}

function decodeWinScore(score: number, ply: number): number {
  if (score >= WIN_THRESHOLD) return score - ply;
  if (score <= -WIN_THRESHOLD) return score + ply;
  return score;
}

function countOccupied(cells: Uint8Array): number {
  let count = 0;
  for (let i = 0; i < cells.length; i++) {
    if (cells[i] !== CELL_EMPTY) count += 1;
  }
  return count;
}

function stoneFromCell(cell: StoneCell): Color {
  return cell === CELL_BLACK ? 'black' : 'white';
}

function otherStone(stone: StoneCell): StoneCell {
  return stone === CELL_BLACK ? CELL_WHITE : CELL_BLACK;
}

function collectRadius2Candidates(
  cells: Uint8Array,
  size: BoardSize,
  stone: StoneCell,
  ruleMode: RuleMode,
  out: number[],
): void {
  out.length = 0;
  const near = new Uint8Array(size * size);
  for (let r = 0; r < size; r++) {
    const off = r * size;
    for (let c = 0; c < size; c++) {
      if (cells[off + c] === CELL_EMPTY) continue;
      const rMin = r >= 2 ? r - 2 : 0;
      const rMax = r + 2 < size ? r + 2 : size - 1;
      const cMin = c >= 2 ? c - 2 : 0;
      const cMax = c + 2 < size ? c + 2 : size - 1;
      for (let nr = rMin; nr <= rMax; nr++) {
        const nOff = nr * size;
        for (let nc = cMin; nc <= cMax; nc++) {
          near[nOff + nc] = 1;
        }
      }
    }
  }

  const filterForbidden = ruleMode === 'renju' && stone === CELL_BLACK;
  for (let i = 0; i < cells.length; i++) {
    if (cells[i] !== CELL_EMPTY || near[i] === 0) continue;
    if (filterForbidden) {
      const r = Math.floor(i / size);
      const c = i % size;
      if (checkForbiddenRaw(cells, size, r, c).forbidden) continue;
    }
    out.push(i);
  }

  // Fallback to full board if every radius-2 cell is forbidden for Black in Renju.
  if (out.length === 0) {
    for (let i = 0; i < cells.length; i++) {
      if (cells[i] !== CELL_EMPTY) continue;
      if (filterForbidden) {
        const r = Math.floor(i / size);
        const c = i % size;
        if (checkForbiddenRaw(cells, size, r, c).forbidden) continue;
      }
      out.push(i);
    }
  }
}

function isLegalMoveRaw(
  cells: Uint8Array,
  size: BoardSize,
  row: number,
  col: number,
  stone: StoneCell,
  ruleMode: RuleMode,
): boolean {
  if (cells[row * size + col] !== CELL_EMPTY) return false;
  if (ruleMode === 'renju' && stone === CELL_BLACK) {
    return !checkForbiddenRaw(cells, size, row, col).forbidden;
  }
  return true;
}

function hasAxisThreePlusNear(
  cells: Uint8Array,
  size: BoardSize,
  row: number,
  col: number,
  stone: StoneCell,
): boolean {
  for (let d = 0; d < 4; d++) {
    const [dr, dc] = DIRECTIONS[d];
    let count = 0;
    for (let k = -4; k <= 4; k++) {
      if (k === 0) continue;
      const r = row + k * dr;
      const c = col + k * dc;
      if (r < 0 || r >= size || c < 0 || c >= size) continue;
      if (cells[r * size + c] === stone) {
        count += 1;
        if (count >= 3) return true;
      }
    }
  }
  return false;
}

function hasLegalStraightFourNext(
  cells: Uint8Array,
  size: BoardSize,
  attacker: StoneCell,
  ruleMode: RuleMode,
): boolean {
  const exactOnly = ruleMode === 'renju' && attacker === CELL_BLACK;
  const fivePts: number[] = [];
  for (let r = 0; r < size; r++) {
    const off = r * size;
    for (let c = 0; c < size; c++) {
      const idx = off + c;
      if (cells[idx] !== CELL_EMPTY) continue;
      if (!hasAxisThreePlusNear(cells, size, r, c, attacker)) continue;
      if (exactOnly && checkForbiddenRaw(cells, size, r, c).forbidden) continue;
      cells[idx] = attacker;
      const cnt = getMakeFivePointsRaw(cells, size, r, c, attacker, exactOnly, fivePts);
      cells[idx] = CELL_EMPTY;
      if (cnt >= 2) return true;
    }
  }
  return false;
}

interface VcfState {
  cells: Uint8Array;
  size: BoardSize;
  attacker: StoneCell;
  defender: StoneCell;
  ruleMode: RuleMode;
  attExact: boolean;
  defExact: boolean;
  zobrist: ZobristTable;
  failed: Map<number, Map<number, number>>;
  deadline: number;
  maxNodes: number;
  nodes: number;
  aborted: boolean;
  enable43Combo: boolean;
  tempAttWins: number[];
  tempDefWins: number[];
  tempFivePts: number[];
}

function getFailedDepth(state: VcfState, hi: number, lo: number): number {
  const inner = state.failed.get(hi);
  if (inner === undefined) return -1;
  const d = inner.get(lo);
  return d === undefined ? -1 : d;
}

function recordFailed(state: VcfState, hi: number, lo: number, depth: number): void {
  let inner = state.failed.get(hi);
  if (inner === undefined) {
    inner = new Map<number, number>();
    state.failed.set(hi, inner);
  }
  const prev = inner.get(lo);
  if (prev === undefined || depth > prev) {
    inner.set(lo, depth);
  }
}

function vcfSearch(
  state: VcfState,
  stepsLeft: number,
  hashHi: number,
  hashLo: number,
): number[] | null {
  if (state.aborted) return null;
  state.nodes += 1;
  if (state.nodes >= state.maxNodes || nowMs() >= state.deadline) {
    state.aborted = true;
    return null;
  }

  if (getFailedDepth(state, hashHi, hashLo) >= stepsLeft) {
    return null;
  }

  const { cells, size, attacker, defender, ruleMode, attExact, defExact, zobrist } = state;
  const attHi = attacker === CELL_BLACK ? zobrist.blackHi : zobrist.whiteHi;
  const attLo = attacker === CELL_BLACK ? zobrist.blackLo : zobrist.whiteLo;
  const defHi = defender === CELL_BLACK ? zobrist.blackHi : zobrist.whiteHi;
  const defLo = defender === CELL_BLACK ? zobrist.blackLo : zobrist.whiteLo;

  // Base case 1: attacker already has an immediate legal win.
  const attWinCount = getImmediateWinIndicesRaw(
    cells,
    size,
    attacker,
    attExact,
    state.tempAttWins,
  );
  if (attWinCount > 0) {
    return [state.tempAttWins[0]];
  }

  if (stepsLeft <= 0) {
    recordFailed(state, hashHi, hashLo, 0);
    return null;
  }

  // Base case 2: check defender counter-four threats.
  const defWinCount = getImmediateWinIndicesRaw(
    cells,
    size,
    defender,
    defExact,
    state.tempDefWins,
  );
  if (defWinCount >= 2) {
    recordFailed(state, hashHi, hashLo, stepsLeft);
    return null;
  }

  const forcingCandidates: number[] = [];
  const forcingScores: number[] = [];

  if (defWinCount === 1) {
    const mustBlockIdx = state.tempDefWins[0];
    const br = Math.floor(mustBlockIdx / size);
    const bc = mustBlockIdx % size;
    if (!attExact || !checkForbiddenRaw(cells, size, br, bc).forbidden) {
      forcingCandidates.push(mustBlockIdx);
      forcingScores.push(1);
    } else {
      recordFailed(state, hashHi, hashLo, stepsLeft);
      return null;
    }
  } else {
    // Collect legal cells with >= 3 attacker stones along an axis that create a four.
    const fivePts: number[] = [];
    for (let r = 0; r < size; r++) {
      const off = r * size;
      for (let c = 0; c < size; c++) {
        const idx = off + c;
        if (cells[idx] !== CELL_EMPTY) continue;
        if (!hasAxisThreePlusNear(cells, size, r, c, attacker)) continue;
        if (attExact && checkForbiddenRaw(cells, size, r, c).forbidden) continue;

        cells[idx] = attacker;
        const fCount = getMakeFivePointsRaw(cells, size, r, c, attacker, attExact, fivePts);
        cells[idx] = CELL_EMPTY;

        if (fCount > 0) {
          // Score forcing moves so straight fours and connected threats are searched first.
          let priority = fCount * 100_000;
          if (fCount === 1) {
            priority += scoreAxesForStoneRaw(cells, size, r, c, attacker, attExact);
          }
          forcingCandidates.push(idx);
          forcingScores.push(priority);
        }
      }
    }
  }

  if (forcingCandidates.length === 0) {
    recordFailed(state, hashHi, hashLo, stepsLeft);
    return null;
  }

  // Insertion-sort descending by priority (small arrays, zero comparator allocations).
  for (let i = 1; i < forcingCandidates.length; i++) {
    const cIdx = forcingCandidates[i];
    const cScore = forcingScores[i];
    let j = i - 1;
    while (j >= 0 && forcingScores[j] < cScore) {
      forcingCandidates[j + 1] = forcingCandidates[j];
      forcingScores[j + 1] = forcingScores[j];
      j -= 1;
    }
    forcingCandidates[j + 1] = cIdx;
    forcingScores[j + 1] = cScore;
  }

  const fivePts = state.tempFivePts;
  let anyChildAborted = false;

  for (let i = 0; i < forcingCandidates.length; i++) {
    const mIdx = forcingCandidates[i];
    const mr = Math.floor(mIdx / size);
    const mc = mIdx % size;

    cells[mIdx] = attacker;
    const fCount = getMakeFivePointsRaw(cells, size, mr, mc, attacker, attExact, fivePts);
    if (fCount === 0) {
      cells[mIdx] = CELL_EMPTY;
      continue;
    }
    if (fCount >= 2) {
      cells[mIdx] = CELL_EMPTY;
      return [mIdx];
    }

    const defIdx = fivePts[0];
    const dr = Math.floor(defIdx / size);
    const dc = defIdx % size;

    // Renju forced-foul win: Black cannot legally block White's four.
    if (defender === CELL_BLACK && ruleMode === 'renju') {
      if (checkForbiddenRaw(cells, size, dr, dc).forbidden) {
        cells[mIdx] = CELL_EMPTY;
        return [mIdx];
      }
    }

    cells[defIdx] = defender;

    // Optional 4-3 combo finish (used only when explicitly enabled).
    if (
      state.enable43Combo &&
      defWinCount === 0 &&
      getImmediateWinIndicesRaw(cells, size, defender, defExact, state.tempDefWins) === 0 &&
      hasLegalStraightFourNext(cells, size, attacker, ruleMode)
    ) {
      cells[defIdx] = CELL_EMPTY;
      cells[mIdx] = CELL_EMPTY;
      return [mIdx, defIdx];
    }

    const nextHi = (hashHi ^ attHi[mIdx] ^ defHi[defIdx]) >>> 0;
    const nextLo = (hashLo ^ attLo[mIdx] ^ defLo[defIdx]) >>> 0;
    const sub = vcfSearch(state, stepsLeft - 1, nextHi, nextLo);

    cells[defIdx] = CELL_EMPTY;
    cells[mIdx] = CELL_EMPTY;

    if (sub !== null) {
      return [mIdx, defIdx, ...sub];
    }
    if (state.aborted) {
      anyChildAborted = true;
      break;
    }
  }

  if (!anyChildAborted && !state.aborted) {
    recordFailed(state, hashHi, hashLo, stepsLeft);
  }
  return null;
}

export function findVCF(
  board: Board,
  attacker: Color,
  maxAttackSteps: number,
  ruleMode: RuleMode,
  options?: VcfOptions,
): Coord[] | null {
  if (maxAttackSteps < 0) return null;
  const { size } = board;
  const cells = board.cells.slice();
  const attStone = COLOR_TO_CELL[attacker];
  const defStone = otherStone(attStone);
  const zobrist = getZobristTable(size);
  const { hi, lo } = computeBoardHash(cells, attStone, zobrist);

  const timeBudgetMs = options?.timeBudgetMs ?? 350;
  const maxNodes = options?.maxNodes ?? 25_000;
  const enable43Combo = options?.enable43Combo ?? false;

  const state: VcfState = {
    cells,
    size,
    attacker: attStone,
    defender: defStone,
    ruleMode,
    attExact: ruleMode === 'renju' && attStone === CELL_BLACK,
    defExact: ruleMode === 'renju' && defStone === CELL_BLACK,
    zobrist,
    failed: new Map<number, Map<number, number>>(),
    deadline: nowMs() + timeBudgetMs,
    maxNodes,
    nodes: 0,
    aborted: false,
    enable43Combo,
    tempAttWins: [],
    tempDefWins: [],
    tempFivePts: [],
  };

  // Iterative deepening guarantees the shortest VCF and populates the failed-state cache.
  for (let d = 1; d <= maxAttackSteps; d++) {
    const pvIdx = vcfSearch(state, d, hi, lo);
    if (pvIdx !== null) {
      const coords: Coord[] = [];
      for (let i = 0; i < pvIdx.length; i++) {
        const idx = pvIdx[i];
        coords.push({ row: Math.floor(idx / size), col: idx % size });
      }
      return coords;
    }
    if (state.aborted) return null;
  }

  // Handle degenerate maxAttackSteps === 0 immediate win query.
  if (maxAttackSteps === 0) {
    const pvIdx = vcfSearch(state, 0, hi, lo);
    if (pvIdx !== null) {
      return [{ row: Math.floor(pvIdx[0] / size), col: pvIdx[0] % size }];
    }
  }

  return null;
}

interface SearchContext {
  cells: Uint8Array;
  size: BoardSize;
  ruleMode: RuleMode;
  zobrist: ZobristTable;
  deadline: number;
  nodes: number;
  aborted: boolean;
  killers: Int16Array; // MAX_KILLER_PLY * 2
  innerCap: (depthRemaining: number) => number;
  rootColor: Color;
}

function sortByScoreDesc(indices: number[], scores: number[]): void {
  for (let i = 1; i < indices.length; i++) {
    const idx = indices[i];
    const sc = scores[i];
    let j = i - 1;
    while (j >= 0 && scores[j] < sc) {
      indices[j + 1] = indices[j];
      scores[j + 1] = scores[j];
      j -= 1;
    }
    indices[j + 1] = idx;
    scores[j + 1] = sc;
  }
}

function collectForcedTacticalIndices(
  cells: Uint8Array,
  size: BoardSize,
  sideStone: StoneCell,
  ruleMode: RuleMode,
  candidates: number[],
): number[] {
  const oppStone = otherStone(sideStone);
  const myExact = ruleMode === 'renju' && sideStone === CELL_BLACK;
  const oppExact = ruleMode === 'renju' && oppStone === CELL_BLACK;
  const forced: number[] = [];
  const fivePts: number[] = [];

  for (let i = 0; i < candidates.length; i++) {
    const idx = candidates[i];
    const r = Math.floor(idx / size);
    const c = idx % size;
    // Check whether opponent playing here would make an open four, four-three, or double fork.
    let keep = false;
    if (!oppExact || !checkForbiddenRaw(cells, size, r, c).forbidden) {
      cells[idx] = oppStone;
      const oppFives = getMakeFivePointsRaw(cells, size, r, c, oppStone, oppExact, fivePts);
      cells[idx] = CELL_EMPTY;
      if (oppFives >= 2) {
        keep = true;
      } else {
        const oppDelta = scoreAxesForStoneRaw(cells, size, r, c, oppStone, oppExact);
        if (oppDelta >= 200_000) {
          keep = true;
        }
      }
    }
    if (!keep) {
      cells[idx] = sideStone;
      const myFives = getMakeFivePointsRaw(cells, size, r, c, sideStone, myExact, fivePts);
      cells[idx] = CELL_EMPTY;
      if (myFives >= 2) {
        keep = true;
      }
    }
    if (keep) forced.push(idx);
  }

  return forced;
}

function orderAndCapCandidates(
  ctx: SearchContext,
  stone: StoneCell,
  ply: number,
  depthRemaining: number,
  ttMove: number,
  cap: number,
  includeTactical: boolean,
  outMoves: number[],
): void {
  const { cells, size, ruleMode } = ctx;
  const color = stoneFromCell(stone);
  const rawCands: number[] = [];
  collectRadius2Candidates(cells, size, stone, ruleMode, rawCands);

  const killerA = ply < MAX_KILLER_PLY ? ctx.killers[ply * 2] : -1;
  const killerB = ply < MAX_KILLER_PLY ? ctx.killers[ply * 2 + 1] : -1;

  const scores: number[] = new Array(rawCands.length);
  for (let i = 0; i < rawCands.length; i++) {
    const idx = rawCands[i];
    let sc = scoreMoveAtRaw(cells, size, Math.floor(idx / size), idx % size, color, ruleMode);
    if (idx === ttMove) sc += 100_000_000;
    else if (idx === killerA) sc += 5_000;
    else if (idx === killerB) sc += 4_000;
    scores[i] = sc;
  }

  sortByScoreDesc(rawCands, scores);

  outMoves.length = 0;
  if (rawCands.length <= cap) {
    for (let i = 0; i < rawCands.length; i++) outMoves.push(rawCands[i]);
    return;
  }

  const chosen = new Uint8Array(size * size);
  for (let i = 0; i < cap; i++) {
    outMoves.push(rawCands[i]);
    chosen[rawCands[i]] = 1;
  }

  if (includeTactical && depthRemaining >= 1) {
    const forced = collectForcedTacticalIndices(cells, size, stone, ruleMode, rawCands);
    for (let i = 0; i < forced.length; i++) {
      const idx = forced[i];
      if (chosen[idx] === 0) {
        outMoves.push(idx);
        chosen[idx] = 1;
      }
    }
  }
}

function negamax(
  ctx: SearchContext,
  depth: number,
  ply: number,
  alpha: number,
  beta: number,
  stone: StoneCell,
  hashHi: number,
  hashLo: number,
): number {
  ctx.nodes += 1;
  if ((ctx.nodes & 255) === 0 && nowMs() >= ctx.deadline) {
    ctx.aborted = true;
    return 0;
  }

  const { cells, size, ruleMode, zobrist } = ctx;
  const opp = otherStone(stone);
  const myExact = ruleMode === 'renju' && stone === CELL_BLACK;
  const oppExact = ruleMode === 'renju' && opp === CELL_BLACK;

  const alphaOrig = alpha;
  const ttSlot = (hashHi ^ hashLo) & TT_MASK;
  let ttMove = -1;
  if (ttDepths[ttSlot] >= depth && ttKeysHi[ttSlot] === hashHi && ttKeysLo[ttSlot] === hashLo) {
    const flag = ttFlags[ttSlot];
    const cachedScore = decodeWinScore(ttScores[ttSlot], ply);
    ttMove = ttBestMoves[ttSlot];
    if (flag === TT_EXACT) return cachedScore;
    if (flag === TT_LOWER && cachedScore > alpha) alpha = cachedScore;
    else if (flag === TT_UPPER && cachedScore < beta) beta = cachedScore;
    if (alpha >= beta) return cachedScore;
  } else if (ttDepths[ttSlot] >= 0 && ttKeysHi[ttSlot] === hashHi && ttKeysLo[ttSlot] === hashLo) {
    ttMove = ttBestMoves[ttSlot];
  }

  // Terminal checks: immediate win on own turn, or opponent multi-threat fork.
  const myWins: number[] = [];
  if (getImmediateWinIndicesRaw(cells, size, stone, myExact, myWins) > 0) {
    return WIN_SCORE - ply;
  }

  const oppWins: number[] = [];
  const oppWinCount = getImmediateWinIndicesRaw(cells, size, opp, oppExact, oppWins);

  if (depth <= 0) {
    return evaluateBoardRaw(cells, size, stoneFromCell(stone), ruleMode);
  }

  const moves: number[] = [];
  if (oppWinCount > 0) {
    for (let i = 0; i < oppWinCount; i++) {
      const idx = oppWins[i];
      if (isLegalMoveRaw(cells, size, Math.floor(idx / size), idx % size, stone, ruleMode)) {
        moves.push(idx);
      }
    }
    if (moves.length === 0) {
      // Every blocking cell is forbidden or multiple threats exist.
      return -(WIN_SCORE - (ply + 1));
    }
    if (oppWinCount >= 2 && moves.length >= 2) {
      return -(WIN_SCORE - (ply + 1));
    }
  } else {
    orderAndCapCandidates(
      ctx,
      stone,
      ply,
      depth,
      ttMove,
      ctx.innerCap(depth),
      depth >= 2,
      moves,
    );
  }

  if (moves.length === 0) {
    return 0;
  }

  const stoneHi = stone === CELL_BLACK ? zobrist.blackHi : zobrist.whiteHi;
  const stoneLo = stone === CELL_BLACK ? zobrist.blackLo : zobrist.whiteLo;

  let bestScore = -INF_SCORE;
  let bestMove = moves[0];

  for (let i = 0; i < moves.length; i++) {
    const mIdx = moves[i];
    cells[mIdx] = stone;
    const nextHi = (hashHi ^ stoneHi[mIdx] ^ zobrist.turnHi) >>> 0;
    const nextLo = (hashLo ^ stoneLo[mIdx] ^ zobrist.turnLo) >>> 0;
    const score = -negamax(ctx, depth - 1, ply + 1, -beta, -alpha, opp, nextHi, nextLo);
    cells[mIdx] = CELL_EMPTY;

    if (ctx.aborted) return 0;

    if (score > bestScore) {
      bestScore = score;
      bestMove = mIdx;
    }
    if (score > alpha) {
      alpha = score;
      if (alpha >= beta) {
        if (ply < MAX_KILLER_PLY && ctx.killers[ply * 2] !== mIdx) {
          ctx.killers[ply * 2 + 1] = ctx.killers[ply * 2];
          ctx.killers[ply * 2] = mIdx;
        }
        break;
      }
    }
  }

  let flag = TT_EXACT;
  if (bestScore <= alphaOrig) flag = TT_UPPER;
  else if (bestScore >= beta) flag = TT_LOWER;

  if (depth >= ttDepths[ttSlot] || ttKeysHi[ttSlot] !== hashHi || ttKeysLo[ttSlot] !== hashLo) {
    ttKeysHi[ttSlot] = hashHi;
    ttKeysLo[ttSlot] = hashLo;
    ttScores[ttSlot] = encodeWinScore(bestScore, ply);
    ttDepths[ttSlot] = depth;
    ttFlags[ttSlot] = flag;
    ttBestMoves[ttSlot] = bestMove;
  }

  return bestScore;
}

function buildPvFromTT(
  cells: Uint8Array,
  size: BoardSize,
  rootMove: number,
  rootStone: StoneCell,
  zobrist: ZobristTable,
  maxLen: number,
): Coord[] {
  const pv: Coord[] = [{ row: Math.floor(rootMove / size), col: rootMove % size }];
  const undo: number[] = [rootMove];
  cells[rootMove] = rootStone;
  let { hi, lo } = computeBoardHash(cells, otherStone(rootStone), zobrist);
  let curStone = otherStone(rootStone);

  for (let i = 1; i < maxLen; i++) {
    const slot = (hi ^ lo) & TT_MASK;
    if (ttDepths[slot] < 0 || ttKeysHi[slot] !== hi || ttKeysLo[slot] !== lo) break;
    const mIdx = ttBestMoves[slot];
    if (mIdx < 0 || mIdx >= cells.length || cells[mIdx] !== CELL_EMPTY) break;
    pv.push({ row: Math.floor(mIdx / size), col: mIdx % size });
    undo.push(mIdx);
    cells[mIdx] = curStone;
    const stoneHi = curStone === CELL_BLACK ? zobrist.blackHi : zobrist.whiteHi;
    const stoneLo = curStone === CELL_BLACK ? zobrist.blackLo : zobrist.whiteLo;
    hi = (hi ^ stoneHi[mIdx] ^ zobrist.turnHi) >>> 0;
    lo = (lo ^ stoneLo[mIdx] ^ zobrist.turnLo) >>> 0;
    curStone = otherStone(curStone);
  }

  for (let i = undo.length - 1; i >= 0; i--) {
    cells[undo[i]] = CELL_EMPTY;
  }
  return pv;
}

function pickLegalBlocks(
  cells: Uint8Array,
  size: BoardSize,
  oppWins: number[],
  myStone: StoneCell,
  ruleMode: RuleMode,
): number[] {
  const blocks: number[] = [];
  for (let i = 0; i < oppWins.length; i++) {
    const idx = oppWins[i];
    if (isLegalMoveRaw(cells, size, Math.floor(idx / size), idx % size, myStone, ruleMode)) {
      blocks.push(idx);
    }
  }
  return blocks;
}

function runBeginner(
  cells: Uint8Array,
  size: BoardSize,
  color: Color,
  ruleMode: RuleMode,
  rng: () => number,
  startMs: number,
): AiSearchResult {
  const myStone = COLOR_TO_CELL[color];
  const oppStone = otherStone(myStone);
  const myExact = ruleMode === 'renju' && myStone === CELL_BLACK;
  const oppExact = ruleMode === 'renju' && oppStone === CELL_BLACK;

  const myWins: number[] = [];
  if (getImmediateWinIndicesRaw(cells, size, myStone, myExact, myWins) > 0) {
    const idx = myWins[0];
    return {
      move: { row: Math.floor(idx / size), col: idx % size },
      score: WIN_SCORE,
      depth: 1,
      nodes: 1,
      elapsedMs: nowMs() - startMs,
    };
  }

  let skippedBlocks: Set<number> | null = null;
  const oppWins: number[] = [];
  if (getImmediateWinIndicesRaw(cells, size, oppStone, oppExact, oppWins) > 0) {
    const legalBlocks = pickLegalBlocks(cells, size, oppWins, myStone, ruleMode);
    if (legalBlocks.length > 0) {
      if (rng() < 0.8) {
        let bestIdx = legalBlocks[0];
        let bestSc = -1;
        for (let i = 0; i < legalBlocks.length; i++) {
          const idx = legalBlocks[i];
          const sc = scoreMoveAtRaw(cells, size, Math.floor(idx / size), idx % size, color, ruleMode);
          if (sc > bestSc) {
            bestSc = sc;
            bestIdx = idx;
          }
        }
        return {
          move: { row: Math.floor(bestIdx / size), col: bestIdx % size },
          score: bestSc,
          depth: 1,
          nodes: legalBlocks.length,
          elapsedMs: nowMs() - startMs,
        };
      }
      skippedBlocks = new Set<number>(legalBlocks);
    }
  }

  const candidates: number[] = [];
  collectRadius2Candidates(cells, size, myStone, ruleMode, candidates);
  if (skippedBlocks !== null) {
    const nonBlocking = candidates.filter((idx) => !skippedBlocks.has(idx));
    if (nonBlocking.length > 0) {
      candidates.length = 0;
      for (let i = 0; i < nonBlocking.length; i++) candidates.push(nonBlocking[i]);
    }
  }
  if (candidates.length === 0) {
    return {
      move: null,
      score: 0,
      depth: 0,
      nodes: 0,
      elapsedMs: nowMs() - startMs,
      noLegalMoves: true,
    };
  }

  const scores: number[] = new Array(candidates.length);
  for (let i = 0; i < candidates.length; i++) {
    const idx = candidates[i];
    scores[i] = scoreMoveAtRaw(cells, size, Math.floor(idx / size), idx % size, color, ruleMode);
  }
  sortByScoreDesc(candidates, scores);

  const poolSize = Math.min(8, Math.max(Math.min(6, candidates.length), candidates.length));
  const weights: number[] = new Array(poolSize);
  let totalWeight = 0;
  for (let i = 0; i < poolSize; i++) {
    const w = Math.pow(Math.max(1, scores[i]), 1.2);
    weights[i] = w;
    totalWeight += w;
  }

  let target = rng() * totalWeight;
  let picked = 0;
  for (let i = 0; i < poolSize; i++) {
    target -= weights[i];
    if (target <= 0) {
      picked = i;
      break;
    }
  }

  const chosenIdx = candidates[picked];
  return {
    move: { row: Math.floor(chosenIdx / size), col: chosenIdx % size },
    score: scores[picked],
    depth: 1,
    nodes: candidates.length,
    elapsedMs: nowMs() - startMs,
  };
}

interface SearchProfile {
  readonly maxDepth: number;
  readonly defaultBudgetMs: number;
  readonly rootCap: number;
  readonly innerCap: (depthRemaining: number) => number;
  readonly ownVcfDepth: number;
  readonly ownVcfBudgetMs: number;
  readonly ownVcfNodes: number;
  readonly oppVcfDepth: number;
  readonly oppVcfBudgetMs: number;
  readonly oppVcfNodes: number;
  readonly allowJitter: boolean;
  readonly includeTactical: boolean;
}

function getProfile(difficulty: Difficulty): SearchProfile {
  switch (difficulty) {
    case 'easy':
      return {
        maxDepth: 2,
        defaultBudgetMs: 300,
        rootCap: 16,
        innerCap: () => 16,
        ownVcfDepth: 0,
        ownVcfBudgetMs: 0,
        ownVcfNodes: 0,
        oppVcfDepth: 0,
        oppVcfBudgetMs: 0,
        oppVcfNodes: 0,
        allowJitter: true,
        includeTactical: true,
      };
    case 'advanced':
      return {
        maxDepth: 4,
        defaultBudgetMs: 600,
        rootCap: 14,
        innerCap: () => 12,
        ownVcfDepth: 6,
        ownVcfBudgetMs: 120,
        ownVcfNodes: 4_000,
        oppVcfDepth: 4,
        oppVcfBudgetMs: 80,
        oppVcfNodes: 2_000,
        allowJitter: false,
        includeTactical: true,
      };
    case 'master':
    case 'beginner':
      return {
        maxDepth: 6,
        defaultBudgetMs: 1400,
        rootCap: 14,
        innerCap: (d) => (d >= 4 ? 10 : 8),
        ownVcfDepth: 12,
        ownVcfBudgetMs: 350,
        ownVcfNodes: 25_000,
        oppVcfDepth: 8,
        oppVcfBudgetMs: 150,
        oppVcfNodes: 10_000,
        allowJitter: false,
        includeTactical: true,
      };
  }
}

function runSearchProfile(
  board: Board,
  color: Color,
  ruleMode: RuleMode,
  profile: SearchProfile,
  budgetMs: number,
  rng: (() => number) | undefined,
  startMs: number,
  isHint: boolean,
): AiSearchResult {
  const { size } = board;
  const cells = board.cells.slice();
  const myStone = COLOR_TO_CELL[color];
  const oppStone = otherStone(myStone);
  const myExact = ruleMode === 'renju' && myStone === CELL_BLACK;
  const oppExact = ruleMode === 'renju' && oppStone === CELL_BLACK;

  // Immediate win check (100% across all difficulties).
  const myWins: number[] = [];
  if (getImmediateWinIndicesRaw(cells, size, myStone, myExact, myWins) > 0) {
    const idx = myWins[0];
    return {
      move: { row: Math.floor(idx / size), col: idx % size },
      score: WIN_SCORE,
      depth: 1,
      nodes: 1,
      elapsedMs: nowMs() - startMs,
    };
  }

  // Mandatory block check against opponent's immediate winning threats.
  const oppWins: number[] = [];
  const oppWinCount = getImmediateWinIndicesRaw(cells, size, oppStone, oppExact, oppWins);
  let forcedRootMoves: number[] | null = null;
  if (oppWinCount > 0) {
    const legalBlocks = pickLegalBlocks(cells, size, oppWins, myStone, ruleMode);
    if (legalBlocks.length === 1) {
      const idx = legalBlocks[0];
      return {
        move: { row: Math.floor(idx / size), col: idx % size },
        score: -Math.round(WIN_SCORE * 0.5),
        depth: 1,
        nodes: 1,
        elapsedMs: nowMs() - startMs,
      };
    }
    if (legalBlocks.length > 1) {
      forcedRootMoves = legalBlocks;
    }
    // If legalBlocks.length === 0 (Renju forced-foul), fall through to best legal move.
  }

  // Pre-verify at least one legal move exists.
  const rootPool: number[] = [];
  if (forcedRootMoves !== null) {
    for (let i = 0; i < forcedRootMoves.length; i++) rootPool.push(forcedRootMoves[i]);
  } else {
    collectRadius2Candidates(cells, size, myStone, ruleMode, rootPool);
  }
  if (rootPool.length === 0) {
    return {
      move: null,
      score: 0,
      depth: 0,
      nodes: 0,
      elapsedMs: nowMs() - startMs,
      noLegalMoves: true,
    };
  }
  if (rootPool.length === 1) {
    const idx = rootPool[0];
    return {
      move: { row: Math.floor(idx / size), col: idx % size },
      score: scoreMoveAtRaw(cells, size, Math.floor(idx / size), idx % size, color, ruleMode),
      depth: 1,
      nodes: 1,
      elapsedMs: nowMs() - startMs,
    };
  }

  // Own VCF search (when no immediate opponent four forces a single response).
  if (profile.ownVcfDepth > 0 && forcedRootMoves === null && oppWinCount === 0) {
    const remainingForVcf = Math.min(profile.ownVcfBudgetMs, Math.max(0, budgetMs - (nowMs() - startMs)));
    if (remainingForVcf > 5) {
      const pureVcf = findVCF({ size, cells }, color, profile.ownVcfDepth, ruleMode, {
        timeBudgetMs: remainingForVcf,
        maxNodes: profile.ownVcfNodes,
        enable43Combo: false,
      });
      if (pureVcf !== null && pureVcf.length > 0) {
        const first = pureVcf[0];
        if (isLegalMoveRaw(cells, size, first.row, first.col, myStone, ruleMode)) {
          return {
            move: first,
            score: WIN_SCORE - pureVcf.length,
            depth: Math.min(profile.ownVcfDepth, Math.ceil(pureVcf.length / 2)),
            nodes: pureVcf.length,
            elapsedMs: nowMs() - startMs,
            vcfFound: true,
            pv: pureVcf,
          };
        }
      }

      // Secondary quick check for 4-3 combo finishes inside remaining VCF allowance.
      const comboBudget = Math.min(
        Math.round(profile.ownVcfBudgetMs * 0.35),
        Math.max(0, budgetMs - (nowMs() - startMs) - 120),
      );
      if (comboBudget > 15) {
        const comboVcf = findVCF({ size, cells }, color, Math.min(profile.ownVcfDepth, 6), ruleMode, {
          timeBudgetMs: comboBudget,
          maxNodes: Math.min(profile.ownVcfNodes, 6_000),
          enable43Combo: true,
        });
        if (comboVcf !== null && comboVcf.length > 0) {
          const first = comboVcf[0];
          if (isLegalMoveRaw(cells, size, first.row, first.col, myStone, ruleMode)) {
            return {
              move: first,
              score: WIN_SCORE - 50 - comboVcf.length,
              depth: Math.ceil(comboVcf.length / 2),
              nodes: comboVcf.length,
              elapsedMs: nowMs() - startMs,
              vcfFound: true,
              pv: comboVcf,
            };
          }
        }
      }
    }
  }

  // Opponent VCF check: inject opponent's forcing squares into root candidates so AB sees defense.
  const injectedIndices: number[] = [];
  if (profile.oppVcfDepth > 0 && forcedRootMoves === null && oppWinCount === 0) {
    const oppBudget = Math.min(
      profile.oppVcfBudgetMs,
      Math.max(0, budgetMs - (nowMs() - startMs) - 150),
    );
    if (oppBudget > 10) {
      const oppColor = oppositeColor(color);
      const oppVcf = findVCF({ size, cells }, oppColor, profile.oppVcfDepth, ruleMode, {
        timeBudgetMs: oppBudget,
        maxNodes: profile.oppVcfNodes,
        enable43Combo: false,
      });
      if (oppVcf !== null) {
        for (let i = 0; i < oppVcf.length; i++) {
          const sq = oppVcf[i];
          if (isLegalMoveRaw(cells, size, sq.row, sq.col, myStone, ruleMode)) {
            injectedIndices.push(sq.row * size + sq.col);
          }
        }
      }
    }
  }

  clearTT();
  const zobrist = getZobristTable(size);
  const { hi: rootHi, lo: rootLo } = computeBoardHash(cells, myStone, zobrist);
  const ctx: SearchContext = {
    cells,
    size,
    ruleMode,
    zobrist,
    deadline: startMs + budgetMs,
    nodes: 0,
    aborted: false,
    killers: new Int16Array(MAX_KILLER_PLY * 2).fill(-1),
    innerCap: profile.innerCap,
    rootColor: color,
  };

  // Build ordered root move list (with forced tactical + opponent VCF injections).
  const rootMoves: number[] = [];
  const rootScoresInit: number[] = new Array(rootPool.length);
  for (let i = 0; i < rootPool.length; i++) {
    const idx = rootPool[i];
    rootScoresInit[i] = scoreMoveAtRaw(cells, size, Math.floor(idx / size), idx % size, color, ruleMode);
  }
  sortByScoreDesc(rootPool, rootScoresInit);

  const chosenFlag = new Uint8Array(size * size);
  const baseCap = Math.min(profile.rootCap, rootPool.length);
  for (let i = 0; i < baseCap; i++) {
    rootMoves.push(rootPool[i]);
    chosenFlag[rootPool[i]] = 1;
  }
  if (forcedRootMoves === null && profile.includeTactical) {
    const forced = collectForcedTacticalIndices(cells, size, myStone, ruleMode, rootPool);
    for (let i = 0; i < forced.length; i++) {
      const idx = forced[i];
      if (chosenFlag[idx] === 0) {
        rootMoves.push(idx);
        chosenFlag[idx] = 1;
      }
    }
  }
  for (let i = 0; i < injectedIndices.length; i++) {
    const idx = injectedIndices[i];
    if (chosenFlag[idx] === 0) {
      rootMoves.push(idx);
      chosenFlag[idx] = 1;
    }
  }

  let bestMoveIdx = rootMoves[0];
  let bestScore = rootScoresInit[0];
  let completedDepth = 0;
  let lastMoveScores: number[] = [];
  const myStoneHi = myStone === CELL_BLACK ? zobrist.blackHi : zobrist.whiteHi;
  const myStoneLo = myStone === CELL_BLACK ? zobrist.blackLo : zobrist.whiteLo;

  for (let depth = 1; depth <= profile.maxDepth; depth++) {
    if (depth > 1 && nowMs() >= ctx.deadline) break;

    let iterBestIdx = rootMoves[0];
    let iterBestScore = -INF_SCORE;
    let alpha = -INF_SCORE;
    const beta = INF_SCORE;
    const iterScores: number[] = new Array(rootMoves.length);
    let iterAborted = false;

    const needExactRootScores =
      !isHint && profile.allowJitter && rng !== undefined && depth === profile.maxDepth;

    for (let i = 0; i < rootMoves.length; i++) {
      const mIdx = rootMoves[i];
      cells[mIdx] = myStone;
      const nextHi = (rootHi ^ myStoneHi[mIdx] ^ zobrist.turnHi) >>> 0;
      const nextLo = (rootLo ^ myStoneLo[mIdx] ^ zobrist.turnLo) >>> 0;
      const searchAlpha = needExactRootScores ? -INF_SCORE : alpha;
      const score = -negamax(ctx, depth - 1, 1, -beta, -searchAlpha, oppStone, nextHi, nextLo);
      cells[mIdx] = CELL_EMPTY;

      if (ctx.aborted) {
        iterAborted = true;
        break;
      }
      iterScores[i] = score;
      if (score > iterBestScore) {
        iterBestScore = score;
        iterBestIdx = mIdx;
      }
      if (score > alpha) {
        alpha = score;
      }
    }

    if (iterAborted) {
      // Discard incomplete depth results and keep the last fully completed depth.
      break;
    }

    bestMoveIdx = iterBestIdx;
    bestScore = iterBestScore;
    completedDepth = depth;
    // Reorder root moves for the next iterative deepening pass using completed scores.
    sortByScoreDesc(rootMoves, iterScores);
    lastMoveScores = iterScores.slice();

    // Stop early if a forced win was proven.
    if (bestScore >= WIN_THRESHOLD) break;
  }

  // Easy-mode mild non-tactical jitter (disabled for hints and tactical positions).
  if (
    !isHint &&
    profile.allowJitter &&
    rng !== undefined &&
    completedDepth > 0 &&
    lastMoveScores.length === rootMoves.length &&
    Math.abs(bestScore) < 50_000
  ) {
    const threshold = bestScore - Math.max(250, Math.abs(bestScore) * 0.05);
    const closeMoves: number[] = [];
    for (let i = 0; i < rootMoves.length; i++) {
      if (lastMoveScores[i] >= threshold) {
        closeMoves.push(rootMoves[i]);
      }
    }
    if (closeMoves.length > 1) {
      const pick = Math.floor(rng() * closeMoves.length);
      bestMoveIdx = closeMoves[Math.min(pick, closeMoves.length - 1)];
    }
  }

  const pv = buildPvFromTT(cells, size, bestMoveIdx, myStone, zobrist, Math.max(1, completedDepth));

  return {
    move: { row: Math.floor(bestMoveIdx / size), col: bestMoveIdx % size },
    score: bestScore,
    depth: completedDepth,
    nodes: ctx.nodes,
    elapsedMs: nowMs() - startMs,
    pv,
  };
}

export function computeBestMove(board: Board, options: AiSearchOptions): AiSearchResult {
  const startMs = nowMs();
  const { size, cells } = board;
  const { color, ruleMode } = options;
  const isHint = options.kind === 'hint';

  if (countOccupied(cells) === 0) {
    return {
      move: getCenter(size),
      score: 0,
      depth: 0,
      nodes: 1,
      elapsedMs: nowMs() - startMs,
    };
  }

  const rng = options.rng ?? Math.random;

  if (!isHint && options.difficulty === 'beginner') {
    return runBeginner(cells, size, color, ruleMode, rng, startMs);
  }

  // Hints use at least advanced strength and cap master at 600ms without beginner randomness.
  const effectiveDifficulty: Difficulty =
    isHint && (options.difficulty === 'beginner' || options.difficulty === 'easy')
      ? 'advanced'
      : options.difficulty;

  const profile = getProfile(effectiveDifficulty);
  const defaultBudget =
    isHint && effectiveDifficulty === 'master' ? 600 : profile.defaultBudgetMs;
  const budgetMs = options.timeBudgetMs ?? defaultBudget;

  return runSearchProfile(
    board,
    color,
    ruleMode,
    profile,
    budgetMs,
    isHint ? undefined : rng,
    startMs,
    isHint,
  );
}

export function computeHint(
  board: Board,
  options: Omit<AiSearchOptions, 'kind'>,
): HintResult {
  const result = computeBestMove(board, { ...options, kind: 'hint' });
  if (result.move === null) {
    return {
      move: null,
      score: result.score,
      reason: 'no-legal-move',
      elapsedMs: result.elapsedMs,
    };
  }

  const { size, cells } = board;
  const myStone = COLOR_TO_CELL[options.color];
  const oppStone = otherStone(myStone);
  const myExact = options.ruleMode === 'renju' && myStone === CELL_BLACK;
  const oppExact = options.ruleMode === 'renju' && oppStone === CELL_BLACK;
  const moveIdx = result.move.row * size + result.move.col;

  let reason: HintReason = 'best';
  const myWins: number[] = [];
  getImmediateWinIndicesRaw(cells, size, myStone, myExact, myWins);
  if (myWins.includes(moveIdx)) {
    reason = 'win';
  } else {
    const oppWins: number[] = [];
    getImmediateWinIndicesRaw(cells, size, oppStone, oppExact, oppWins);
    if (oppWins.includes(moveIdx)) {
      reason = 'block';
    } else if (result.vcfFound) {
      reason = 'vcf';
    }
  }

  return {
    move: result.move,
    score: result.score,
    reason,
    elapsedMs: result.elapsedMs,
  };
}
