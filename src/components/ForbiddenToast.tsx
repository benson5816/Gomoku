import type { ForbiddenToastState } from '../game/gameController';

export interface ForbiddenToastProps {
  readonly toast: ForbiddenToastState | null;
}

/**
 * 專業禁手大字高對比浮動提示：固定 pointer-events: none，不阻擋玩家改下其他位置。
 */
export function ForbiddenToast({ toast }: ForbiddenToastProps) {
  if (!toast) {
    return null;
  }

  return (
    <div
      key={toast.id}
      className="forbidden-toast"
      data-testid="forbidden-toast"
      role="alert"
      aria-live="assertive"
    >
      <p className="forbidden-toast-title">{toast.title}</p>
      <p className="forbidden-toast-detail">{toast.detail}</p>
    </div>
  );
}
