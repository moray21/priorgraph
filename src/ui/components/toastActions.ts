import type { CanonicalId } from "../../domain/schema";
import { useHistoryStore } from "../../store/historyStore";
import { useKnownStore } from "../../store/knownStore";
import { useUiStore } from "../../store/uiStore";

let toastSequence = 0;

/**
 * 概念の既知状態を切り替え、誤タップ救済用の「元に戻す」トーストと単一ライブリージョン通知を発火する。
 * `pushKnownEntry` が同期実行されるため、DB 書き込み待機前に revision を捕捉して整合を保つ。
 */
export function toggleKnownWithUndoToast(
  input: { canonicalId: CanonicalId; label: string },
  onAnnounce?: (message: string) => void,
): Promise<boolean> {
  const beforeRevision = useHistoryStore.getState().revision;
  const togglePromise = useKnownStore.getState().toggleKnown(input);
  const afterRevision = useHistoryStore.getState().revision;

  return togglePromise.then((nowKnown) => {
    const message = nowKnown
      ? `${input.label}を既知にしました`
      : `${input.label}を未学習に戻しました`;

    const didRecordHistory = afterRevision > beforeRevision;
    const isLatestHistory = useHistoryStore.getState().revision === afterRevision;

    // DB 書き込み待機中に別の履歴操作が先に進んだ場合は、新しいトーストを上書きせず誤った Undo 案内を出さない
    if (didRecordHistory && !isLatestHistory) {
      onAnnounce?.(message);
      return nowKnown;
    }

    toastSequence += 1;
    const canOfferUndo = didRecordHistory && isLatestHistory;
    useUiStore.getState().showToast({
      id: `known-toast-${toastSequence}`,
      message,
      variant: "info",
      ...(canOfferUndo
        ? {
            actionLabel: "元に戻す",
            actionType: "undo" as const,
            undoRevision: afterRevision,
          }
        : {}),
    });

    onAnnounce?.(canOfferUndo ? `${message}。元に戻す操作が可能です` : message);
    return nowKnown;
  });
}
