import { ConfirmDialog } from './components/ConfirmDialog';
import { GameScreen } from './components/GameScreen';
import { MainMenu } from './components/MainMenu';
import { useGameController } from './game/useGameController';

/**
 * 應用程式根元件：依狀態機切換主選單與對局畫面，並統一掛載確認對話框。
 */
export function App() {
  const { snapshot, controller } = useGameController();

  return (
    <>
      {snapshot.phase === 'menu' ? (
        <MainMenu snapshot={snapshot} controller={controller} />
      ) : (
        <GameScreen snapshot={snapshot} controller={controller} />
      )}

      {snapshot.confirmDialog !== null && (
        <ConfirmDialog snapshot={snapshot} controller={controller} />
      )}
    </>
  );
}
