import {
  DIFFICULTY_BOARD_SIZE,
  DIFFICULTY_LABELS,
  FORBIDDEN_REASON_LABELS,
} from '../engine/types';
import type {
  BoardSize,
  Color,
  Coord,
  Difficulty,
  ForbiddenReason,
  PlayerSideChoice,
  RuleMode,
} from '../engine/types';

export { DIFFICULTY_BOARD_SIZE, DIFFICULTY_LABELS, FORBIDDEN_REASON_LABELS };

export interface DifficultyMeta {
  readonly id: Difficulty;
  readonly label: string;
  readonly boardSize: BoardSize;
  readonly boardLabel: string;
  readonly subtitle: string;
  readonly description: string;
}

export const DIFFICULTY_ORDER: readonly Difficulty[] = [
  'beginner',
  'easy',
  'advanced',
  'master',
];

export const DIFFICULTY_META: Readonly<Record<Difficulty, DifficultyMeta>> = {
  beginner: {
    id: 'beginner',
    label: '入門',
    boardSize: 11,
    boardLabel: '11×11',
    subtitle: '輕鬆體驗',
    description: '偶爾放水，適合入門練習',
  },
  easy: {
    id: 'easy',
    label: '輕鬆',
    boardSize: 11,
    boardLabel: '11×11',
    subtitle: '基本攻防',
    description: '具備基本攻防與自然變化',
  },
  advanced: {
    id: 'advanced',
    label: '進階',
    boardSize: 15,
    boardLabel: '15×15',
    subtitle: '算殺進攻',
    description: '防守雙活三並支援淺層算殺',
  },
  master: {
    id: 'master',
    label: '高手',
    boardSize: 15,
    boardLabel: '15×15',
    subtitle: '強力挑戰',
    description: '深度搜尋與四三組合殺',
  },
};

export const SIDE_CHOICE_ORDER: readonly PlayerSideChoice[] = [
  'black',
  'white',
  'random',
];

export const SIDE_CHOICE_LABELS: Readonly<Record<PlayerSideChoice, string>> = {
  black: '執黑先手',
  white: '執白後手',
  random: '隨機',
};

export const COLOR_LABELS: Readonly<Record<Color, string>> = {
  black: '執黑',
  white: '執白',
};

export const COLOR_STONE_LABELS: Readonly<Record<Color, string>> = {
  black: '黑棋',
  white: '白棋',
};

export const RULE_MODE_ORDER: readonly RuleMode[] = ['freestyle', 'renju'];

export const RULE_MODE_LABELS: Readonly<Record<RuleMode, string>> = {
  freestyle: '無禁手',
  renju: '專業禁手',
};

export const RULE_MODE_DESCRIPTIONS: Readonly<Record<RuleMode, string>> = {
  freestyle: '連成五子或以上即獲勝',
  renju: '黑棋禁三三、四四、長連，五連優先，不預標禁手',
};

export const FORBIDDEN_TOAST_TITLES: Readonly<Record<ForbiddenReason, string>> = {
  'double-three': '禁手：三三',
  'double-four': '禁手：四四',
  overline: '禁手：長連',
};

export const FORBIDDEN_TOAST_DETAIL = '黑棋禁止落子於此，請改下其他位置';
export const NO_LEGAL_MOVE_TOAST = '黑棋無合法落點，和局收場';
export const NO_LEGAL_HINT_TOAST = '目前無合法落點可提示';
export const AI_ERROR_TOAST = '電腦運算異常，請再試一次';

export const HOSHI_COORDS: Readonly<Record<BoardSize, readonly Coord[]>> = {
  11: [
    { row: 5, col: 5 },
    { row: 2, col: 2 },
    { row: 2, col: 8 },
    { row: 8, col: 2 },
    { row: 8, col: 8 },
  ],
  15: [
    { row: 7, col: 7 },
    { row: 3, col: 3 },
    { row: 3, col: 11 },
    { row: 11, col: 3 },
    { row: 11, col: 11 },
  ],
};

export const BOARD_COL_LABELS = 'ABCDEFGHIJKLMNO';

export const HOLD_DELAY_MS = 130;
export const DRAG_THRESHOLD_PX = 6;
export const LOUPE_ZOOM = 2.1;
export const LOUPE_OFFSET_Y = 88;
export const LOUPE_MIN_DIAMETER = 108;
export const LOUPE_MAX_DIAMETER = 132;
export const MIN_AI_DELAY_MS_MIN = 380;
export const MIN_AI_DELAY_MS_MAX = 500;
export const HINT_TIME_BUDGET_MS = 450;
export const FORBIDDEN_TOAST_MS = 2600;
export const INFO_TOAST_MS = 3200;
export const BOARD_HIT_MARGIN_FACTOR = 0.55;
export const RESTART_CONFIRM_MIN_MOVES = 2;
