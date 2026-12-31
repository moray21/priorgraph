import { useEffect } from "react";
import { useUiStore } from "../../store/uiStore";
import { redo, undo } from "../../store/undoRedo";

/** グローバルショートカットフックの設定 */
export interface UseGlobalShortcutsOptions {
  /** 操作結果を単一ライブリージョンへ通知するコールバック */
  onAnnounce?: (message: string) => void;
}

/**
 * 入力フォーム・編集可能領域にフォーカスがあるか判定する。
 * 該当要素の操作中はグローバルショートカットを無効化してブラウザ標準入力を優先する。
 */
export function isEditableEventTarget(target: EventTarget | null): boolean {
  if (typeof HTMLElement === "undefined" || !(target instanceof HTMLElement)) {
    return false;
  }
  const tagName = target.tagName;
  if (tagName === "INPUT" || tagName === "TEXTAREA" || tagName === "SELECT") {
    return true;
  }
  if (target.isContentEditable) {
    return true;
  }
  return target.closest('[contenteditable]:not([contenteditable="false"])') !== null;
}

/**
 * PC 向けグローバルキーボードショートカットを登録する。
 * - `Cmd/Ctrl + Z`: 元に戻す（Undo）
 * - `Cmd/Ctrl + Shift + Z` / `Ctrl + Y`: やり直す（Redo）
 * - `Esc`: 右側パネル（履歴 / ノード詳細）を閉じる
 * - `H`: 履歴パネルを切り替える
 */
export function useGlobalShortcuts({ onAnnounce }: UseGlobalShortcutsOptions = {}): void {
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.isComposing || event.keyCode === 229) {
        return;
      }

      if (isEditableEventTarget(event.target)) {
        return;
      }

      const uiState = useUiStore.getState();

      // モーダル（<dialog>）表示中は背景のショートカット操作を無効化し、Esc はネイティブ処理に委ねる
      if (uiState.isNewMapModalOpen) {
        return;
      }

      if (event.key === "Escape") {
        if (uiState.rightPanel !== "closed") {
          event.preventDefault();
          uiState.closeRightPanel();
          onAnnounce?.("パネルを閉じました");
        }
        return;
      }

      const key = event.key.toLowerCase();
      const hasPrimaryModifier = event.metaKey || event.ctrlKey;

      if (hasPrimaryModifier && !event.altKey && key === "z") {
        event.preventDefault();
        if (event.shiftKey) {
          void redo().then((applied) => {
            if (applied) {
              useUiStore.getState().dismissUndoToast();
              onAnnounce?.("取り消した操作をやり直しました");
            }
          });
        } else {
          void undo().then((applied) => {
            if (applied) {
              useUiStore.getState().dismissUndoToast();
              onAnnounce?.("直前の操作を取り消しました");
            }
          });
        }
        return;
      }

      if (!event.metaKey && event.ctrlKey && !event.altKey && !event.shiftKey && key === "y") {
        event.preventDefault();
        void redo().then((applied) => {
          if (applied) {
            useUiStore.getState().dismissUndoToast();
            onAnnounce?.("取り消した操作をやり直しました");
          }
        });
        return;
      }

      if (!hasPrimaryModifier && !event.altKey && !event.shiftKey && key === "h") {
        event.preventDefault();
        uiState.toggleHistoryPanel();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [onAnnounce]);
}
