import { Undo2, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useHistoryStore } from "../../store/historyStore";
import { useUiStore, type UiToast } from "../../store/uiStore";
import { undo } from "../../store/undoRedo";

const AUTO_DISMISS_MS = 6000;

/** ToastViewport のプロパティ */
export interface ToastViewportProps {
  /** 操作結果を単一ライブリージョンへ通知するコールバック */
  onAnnounce?: (message: string) => void;
}

function getToastToneClassName(variant: UiToast["variant"]): string {
  switch (variant) {
    case "success":
      return "border-emerald-300 bg-emerald-950 text-emerald-50";
    case "warning":
      return "border-amber-300 bg-amber-950 text-amber-50";
    case "error":
      return "border-rose-300 bg-rose-950 text-rose-50";
    case "info":
      return "border-slate-700 bg-slate-900 text-white";
  }
}

function supportsManualPopover(element: HTMLElement): boolean {
  return (
    typeof HTMLElement !== "undefined" &&
    Object.hasOwn(HTMLElement.prototype, "popover") &&
    typeof element.showPopover === "function" &&
    typeof element.hidePopover === "function"
  );
}

/**
 * 画面下部固定のトースト通知領域。
 * - `popover="manual"` 対応ブラウザではトップレイヤーで非モーダル表示し、非対応環境では固定配置へフォールバックする
 * - モーダル（`<dialog>`）表示中は背景通知を抑止する
 * - ホバー／フォーカス中は自動消去を一時停止し、誤タップ救済の「元に戻す」操作を確実に届ける
 * - 二重読み上げを避けるため `role="status"` を重ねず、通知文言は `onAnnounce` 経由の単一ライブリージョンへ集約する
 */
export function ToastViewport({ onAnnounce }: ToastViewportProps) {
  const toast = useUiStore((state) => state.toast);
  const isNewMapModalOpen = useUiStore((state) => state.isNewMapModalOpen);
  const dismissToast = useUiStore((state) => state.dismissToast);
  const historyRevision = useHistoryStore((state) => state.revision);

  const [pausedToastId, setPausedToastId] = useState<string | null>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const remainingMsRef = useRef<number>(AUTO_DISMISS_MS);
  const timerStartRef = useRef<number | null>(null);
  const lastToastIdRef = useRef<string | null>(null);

  const visibleToast = isNewMapModalOpen ? null : toast;
  const isPaused = visibleToast !== null && pausedToastId === visibleToast.id;

  // トースト切替時に残り自動消去時間をリセットする
  useEffect(() => {
    if (toast === null) {
      lastToastIdRef.current = null;
      return;
    }
    if (lastToastIdRef.current !== toast.id) {
      lastToastIdRef.current = toast.id;
      remainingMsRef.current = AUTO_DISMISS_MS;
      timerStartRef.current = null;
    }
  }, [toast]);

  // 別の履歴操作が行われたら古い Undo トーストを自動破棄して誤巻き戻しを防ぐ
  useEffect(() => {
    if (
      toast !== null &&
      toast.actionType === "undo" &&
      toast.undoRevision !== undefined &&
      historyRevision !== toast.undoRevision
    ) {
      dismissToast(toast.id);
    }
  }, [toast, historyRevision, dismissToast]);

  // Popover API 対応環境のみ手動ポップオーバーを同期開閉する
  useEffect(() => {
    const element = popoverRef.current;
    if (element === null || !supportsManualPopover(element)) {
      return;
    }
    if (visibleToast !== null) {
      try {
        if (!element.matches(":popover-open")) {
          element.showPopover();
        }
      } catch {
        // jsdom や一部ブラウザの例外時は通常固定配置のまま表示を継続する
      }
      return;
    }
    try {
      if (element.matches(":popover-open")) {
        element.hidePopover();
      }
    } catch {
      // 既に閉じている場合は無視する
    }
  }, [visibleToast]);

  // ホバー／フォーカス中は自動消去タイマーを一時停止し、復帰後に残り時間で再開する
  useEffect(() => {
    if (visibleToast === null || isPaused) {
      if (timerStartRef.current !== null) {
        remainingMsRef.current = Math.max(
          0,
          remainingMsRef.current - (Date.now() - timerStartRef.current),
        );
        timerStartRef.current = null;
      }
      return;
    }

    const delay = Math.max(0, remainingMsRef.current);
    timerStartRef.current = Date.now();
    const timerId = window.setTimeout(() => {
      timerStartRef.current = null;
      dismissToast(visibleToast.id);
    }, delay);

    return () => {
      window.clearTimeout(timerId);
      if (timerStartRef.current !== null) {
        remainingMsRef.current = Math.max(
          0,
          remainingMsRef.current - (Date.now() - timerStartRef.current),
        );
        timerStartRef.current = null;
      }
    };
  }, [visibleToast, isPaused, dismissToast]);

  const restoreFocusIfInside = useCallback(() => {
    const container = popoverRef.current;
    const active = document.activeElement;
    if (
      container !== null &&
      active instanceof HTMLElement &&
      container.contains(active) &&
      previousFocusRef.current?.isConnected
    ) {
      previousFocusRef.current.focus({ preventScroll: true });
    }
    previousFocusRef.current = null;
  }, []);

  const handleDismiss = useCallback(() => {
    if (toast === null) {
      return;
    }
    restoreFocusIfInside();
    dismissToast(toast.id);
  }, [toast, restoreFocusIfInside, dismissToast]);

  const handleUndo = useCallback(() => {
    if (toast === null || toast.actionType !== "undo") {
      return;
    }
    const targetToastId = toast.id;
    const expectedRevision = toast.undoRevision;
    restoreFocusIfInside();
    dismissToast(targetToastId);

    if (
      expectedRevision !== undefined &&
      useHistoryStore.getState().revision !== expectedRevision
    ) {
      onAnnounce?.("別の操作が行われたため元に戻せませんでした");
      return;
    }

    void undo().then((applied) => {
      if (applied) {
        onAnnounce?.("直前の操作を取り消しました");
      }
    });
  }, [toast, restoreFocusIfInside, dismissToast, onAnnounce]);

  const isPopoverNative =
    typeof HTMLElement !== "undefined" && Object.hasOwn(HTMLElement.prototype, "popover");

  return (
    <div
      role="region"
      aria-label="通知"
      className="pointer-events-none fixed inset-x-0 bottom-[max(1rem,env(safe-area-inset-bottom))] z-40 flex justify-center px-3"
    >
      {visibleToast !== null && (
        <div
          ref={popoverRef}
          popover={isPopoverNative ? "manual" : undefined}
          onMouseEnter={() => setPausedToastId(visibleToast.id)}
          onMouseLeave={() => setPausedToastId(null)}
          onFocusCapture={(event) => {
            const related = event.relatedTarget;
            if (
              popoverRef.current !== null &&
              related instanceof HTMLElement &&
              related !== document.body &&
              !popoverRef.current.contains(related)
            ) {
              previousFocusRef.current = related;
            }
            setPausedToastId(visibleToast.id);
          }}
          onBlurCapture={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
              setPausedToastId(null);
            }
          }}
          onPointerDownCapture={() => {
            if (
              popoverRef.current !== null &&
              document.activeElement instanceof HTMLElement &&
              !popoverRef.current.contains(document.activeElement)
            ) {
              previousFocusRef.current = document.activeElement;
            }
          }}
          className="priorgraph-toast-popover pointer-events-auto fixed inset-x-3 bottom-[max(1rem,env(safe-area-inset-bottom))] mx-auto w-auto max-w-md sm:inset-x-auto sm:left-1/2 sm:w-max sm:max-w-[min(28rem,calc(100vw-1.5rem))] sm:-translate-x-1/2"
        >
          <div
            className={`priorgraph-toast-enter flex flex-wrap items-center gap-2 rounded-xl border px-3.5 py-2.5 text-sm shadow-lg ${getToastToneClassName(visibleToast.variant)}`}
          >
            <p className="min-w-0 flex-1 leading-snug break-words">{visibleToast.message}</p>

            <div className="flex shrink-0 items-center gap-1.5">
              {visibleToast.actionType === "undo" && (
                <button
                  type="button"
                  onClick={handleUndo}
                  className="inline-flex min-h-9 items-center gap-1 rounded-lg bg-white px-2.5 text-xs font-semibold text-slate-900 transition-colors hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-400"
                >
                  <Undo2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>{visibleToast.actionLabel ?? "元に戻す"}</span>
                </button>
              )}

              <button
                type="button"
                onClick={handleDismiss}
                aria-label="通知を閉じる"
                className="inline-flex min-h-9 min-w-9 items-center justify-center rounded-lg text-slate-200 transition-colors hover:bg-white/15 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-400"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
