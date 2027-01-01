import type { CanonicalPromotionCandidate } from "../../infra/pipeline";
import { useKnownStore } from "../../store/knownStore";
import { useUiStore, type UiToastVariant } from "../../store/uiStore";

let pipelineToastSeq = 0;

/**
 * Wikipedia で後から確定した Wikidata QID（`wd:Q<digits>`）を用いて、
 * 既存の既知辞書に存在する `wiki:` / `custom:` レコードを昇格する。
 * 既存マップ内のノード ID は書き換えず、`aliases` 逆引きで透過解決する。
 */
export async function applyCanonicalPromotions(
  promotions: readonly CanonicalPromotionCandidate[],
): Promise<number> {
  if (promotions.length === 0) {
    return 0;
  }
  const knownState = useKnownStore.getState();
  let promotedCount = 0;
  const processedPairs = new Set<string>();

  for (const candidate of promotions) {
    if (candidate.oldId === candidate.newId) {
      continue;
    }
    const pairKey = `${candidate.oldId}->${candidate.newId}`;
    if (processedPairs.has(pairKey)) {
      continue;
    }
    processedPairs.add(pairKey);

    if (!useKnownStore.getState().concepts[candidate.oldId]) {
      continue;
    }
    const promoted = await knownState.promoteCanonicalId(
      candidate.oldId,
      candidate.newId,
      candidate.label,
    );
    if (promoted) {
      promotedCount += 1;
    }
  }

  return promotedCount;
}

/**
 * パイプライン処理結果のトースト通知を発火する。
 * `undoRevision` を指定した場合は誤巻き戻し防止ガード付き Undo ボタンを付与する。
 */
export function showPipelineToast(params: {
  message: string;
  variant: UiToastVariant;
  undoRevision?: number;
  onAnnounce?: (message: string) => void;
}): void {
  pipelineToastSeq += 1;
  const canOfferUndo = params.undoRevision !== undefined;
  useUiStore.getState().showToast({
    id: `pipeline-toast-${pipelineToastSeq}`,
    message: params.message,
    variant: params.variant,
    ...(canOfferUndo
      ? {
          actionLabel: "元に戻す",
          actionType: "undo" as const,
          undoRevision: params.undoRevision,
        }
      : {}),
  });
  params.onAnnounce?.(canOfferUndo ? `${params.message}。元に戻す操作が可能です` : params.message);
}
