import { describe, expect, it } from "vitest";
import {
  clearOpenAlexApiKey,
  loadOpenAlexApiKey,
  OPENALEX_API_KEY_STORAGE_KEY,
  saveOpenAlexApiKey,
} from "./openAlexSettings";

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

describe("openAlexSettings", () => {
  it("OpenAlex API キーを端末ローカルストレージへ保存・読込・削除できる", () => {
    const storage = createMemoryStorage();
    expect(loadOpenAlexApiKey(storage)).toBeUndefined();

    expect(saveOpenAlexApiKey("  oa-secret-key  ", storage)).toBe(true);
    expect(storage.getItem(OPENALEX_API_KEY_STORAGE_KEY)).toBe("oa-secret-key");
    expect(loadOpenAlexApiKey(storage)).toBe("oa-secret-key");

    expect(clearOpenAlexApiKey(storage)).toBe(true);
    expect(loadOpenAlexApiKey(storage)).toBeUndefined();
  });

  it("空文字を保存するとキーを削除する", () => {
    const storage = createMemoryStorage();
    saveOpenAlexApiKey("oa-secret", storage);
    expect(saveOpenAlexApiKey("   ", storage)).toBe(true);
    expect(loadOpenAlexApiKey(storage)).toBeUndefined();
  });

  it("ストレージ例外時にもクラッシュせず安全にフォールバックする", () => {
    const brokenStorage: Storage = {
      length: 0,
      clear() {
        throw new Error("denied");
      },
      getItem() {
        throw new Error("denied");
      },
      key() {
        return null;
      },
      removeItem() {
        throw new Error("denied");
      },
      setItem() {
        throw new Error("denied");
      },
    };

    expect(loadOpenAlexApiKey(brokenStorage)).toBeUndefined();
    expect(saveOpenAlexApiKey("oa-key", brokenStorage)).toBe(false);
    expect(clearOpenAlexApiKey(brokenStorage)).toBe(false);
  });
});
