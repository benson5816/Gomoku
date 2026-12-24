import { useEffect, useRef } from 'react';
import type { GameController, GameSnapshot } from '../game/gameController';

export interface ConfirmDialogProps {
  readonly snapshot: GameSnapshot;
  readonly controller: GameController;
}

/**
 * 防誤觸確認對話框（支援 Escape 取消與點擊遮罩關閉，預設聚焦於「取消」按鈕）。
 */
export function ConfirmDialog({ snapshot, controller }: ConfirmDialogProps) {
  const kind = snapshot.confirmDialog;
  const cancelBtnRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!kind) return;
    cancelBtnRef.current?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        controller.cancelDialog();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [kind, controller]);

  if (!kind) {
    return null;
  }

  const isRestart = kind === 'restart';
  const testId = isRestart ? 'restart-modal' : 'clear-stats-modal';
  const titleId = isRestart ? 'confirm-restart-title' : 'confirm-clear-title';
  const title = isRestart ? '確定要重新開始嗎？' : '確定要清除所有戰績嗎？';
  const body = isRestart
    ? `目前對局已進行 ${snapshot.moves.length} 手，重來後將清空盤面並開始新對局。`
    : '清除後，各難度的勝、負、和紀錄都會歸零，且無法復原。';
  const okLabel = isRestart ? '確定重來' : '確定清除';

  return (
    <div
      className="modal-backdrop"
      onClick={() => controller.cancelDialog()}
    >
      <div
        className="modal-card"
        data-testid={testId}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onClick={(e) => e.stopPropagation()}
      >
        <h2 id={titleId} className="confirm-title">
          {title}
        </h2>
        <p className="confirm-body">{body}</p>
        <div className="confirm-actions">
          <button
            ref={cancelBtnRef}
            type="button"
            className="confirm-btn btn-subtle"
            data-testid="btn-confirm-cancel"
            onClick={() => controller.cancelDialog()}
          >
            取消
          </button>
          <button
            type="button"
            className={`confirm-btn ${isRestart ? 'btn-primary' : 'btn-danger'}`}
            data-testid="btn-confirm-ok"
            onClick={() => controller.confirmAction()}
          >
            {okLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
