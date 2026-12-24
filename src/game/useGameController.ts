import { useEffect, useSyncExternalStore } from 'react';
import { GameController } from './gameController';
import type { GameSnapshot } from './gameController';
import { soundManager } from './sound';

let singletonController: GameController | null = null;

export function getGameController(): GameController {
  if (!singletonController) {
    singletonController = new GameController();
  }
  return singletonController;
}

export interface UseGameControllerResult {
  readonly snapshot: GameSnapshot;
  readonly controller: GameController;
}

/**
 * 橋接純 TypeScript `GameController` 與 React `useSyncExternalStore`，
 * 並於首次使用者互動手勢時惰性解鎖 Web Audio。
 */
export function useGameController(): UseGameControllerResult {
  const controller = getGameController();
  const snapshot = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getSnapshot,
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleFirstGesture = () => {
      soundManager.unlock();
      window.removeEventListener('pointerdown', handleFirstGesture);
      window.removeEventListener('click', handleFirstGesture);
      window.removeEventListener('keydown', handleFirstGesture);
    };
    window.addEventListener('pointerdown', handleFirstGesture, { passive: true });
    window.addEventListener('click', handleFirstGesture, { passive: true });
    window.addEventListener('keydown', handleFirstGesture, { passive: true });
    return () => {
      window.removeEventListener('pointerdown', handleFirstGesture);
      window.removeEventListener('click', handleFirstGesture);
      window.removeEventListener('keydown', handleFirstGesture);
    };
  }, []);

  return { snapshot, controller };
}
