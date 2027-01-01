/** 端末ローカル保存用の OpenAlex API キー localStorage キー（Drive 同期対象外・apiCache 非保存） */
export const OPENALEX_API_KEY_STORAGE_KEY = "priorgraph:openalex_api_key";

function getSafeLocalStorage(): Storage | null {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage;
    }
    if (typeof globalThis !== "undefined" && "localStorage" in globalThis) {
      return globalThis.localStorage ?? null;
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * 端末ローカル（localStorage）に保存された任意の OpenAlex API キーを取得する。
 * 未設定またはストレージ利用不可時は undefined を返す。
 */
export function loadOpenAlexApiKey(
  storage: Storage | null = getSafeLocalStorage(),
): string | undefined {
  if (!storage) {
    return undefined;
  }
  try {
    const raw = storage.getItem(OPENALEX_API_KEY_STORAGE_KEY);
    const trimmed = raw?.trim() ?? "";
    return trimmed.length > 0 ? trimmed : undefined;
  } catch {
    return undefined;
  }
}

/**
 * 任意の OpenAlex API キーを端末ローカル（localStorage）へ保存する。
 * 空文字が渡された場合はキーを削除する。
 */
export function saveOpenAlexApiKey(
  apiKey: string,
  storage: Storage | null = getSafeLocalStorage(),
): boolean {
  if (!storage) {
    return false;
  }
  const trimmed = apiKey.trim();
  try {
    if (trimmed.length === 0) {
      storage.removeItem(OPENALEX_API_KEY_STORAGE_KEY);
    } else {
      storage.setItem(OPENALEX_API_KEY_STORAGE_KEY, trimmed);
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * 端末ローカルに保存された OpenAlex API キーを削除する。
 */
export function clearOpenAlexApiKey(storage: Storage | null = getSafeLocalStorage()): boolean {
  if (!storage) {
    return false;
  }
  try {
    storage.removeItem(OPENALEX_API_KEY_STORAGE_KEY);
    return true;
  } catch {
    return false;
  }
}
