import { describe, expect, it, vi } from "vitest";
import {
  GOOGLE_DRIVE_SCOPE,
  TOKEN_EXPIRY_SKEW_MS,
  createGoogleAuthClient,
  type GisOAuth2Namespace,
  type GisTokenClientError,
  type GisTokenResponse,
} from "./googleAuth";

function createMockOAuth2(options: {
  onRequest?: (
    callback: (res: GisTokenResponse) => void,
    errorCallback?: (err: GisTokenClientError) => void,
    overrideConfig?: { prompt?: string },
  ) => void;
}) {
  const initTokenClient = vi.fn((config: Parameters<GisOAuth2Namespace["initTokenClient"]>[0]) => ({
    requestAccessToken: vi.fn((overrideConfig?: { prompt?: string }) => {
      options.onRequest?.(config.callback, config.error_callback, overrideConfig);
    }),
  }));
  const revoke = vi.fn((_token: string, done?: () => void) => {
    done?.();
  });
  return {
    oauth2: { initTokenClient, revoke } satisfies GisOAuth2Namespace,
    initTokenClient,
    revoke,
  };
}

describe("createGoogleAuthClient", () => {
  it("Client ID 未設定時は isConfigured=false となり not_configured エラーを返す", async () => {
    const auth = createGoogleAuthClient({ clientId: "" });
    expect(auth.isConfigured()).toBe(false);
    await expect(auth.requestAccessToken()).rejects.toMatchObject({
      name: "GoogleAuthError",
      code: "not_configured",
    });
  });

  it("drive.file スコープでトークンを取得し、期限切れマージン到達時に自動失効する", async () => {
    let currentTime = 1_000_000;
    const mock = createMockOAuth2({
      onRequest: (callback) => {
        callback({ access_token: "token-123", expires_in: 120 });
      },
    });
    const loadScript = vi.fn(async () => {});
    const auth = createGoogleAuthClient({
      clientId: "client-id.apps.googleusercontent.com",
      loadScript,
      getOAuth2: () => mock.oauth2,
      now: () => currentTime,
    });

    expect(auth.isConfigured()).toBe(true);
    expect(auth.hasValidAccessToken()).toBe(false);

    const token = await auth.requestAccessToken({ prompt: "consent" });
    expect(token).toBe("token-123");
    expect(loadScript).toHaveBeenCalledTimes(1);
    expect(mock.initTokenClient).toHaveBeenCalledWith(
      expect.objectContaining({
        client_id: "client-id.apps.googleusercontent.com",
        scope: GOOGLE_DRIVE_SCOPE,
      }),
    );
    expect(auth.getAccessToken()).toBe("token-123");
    expect(auth.hasValidAccessToken()).toBe(true);

    // 有効期限 - 60秒マージン到達で失効扱いになる
    currentTime += 120 * 1000 - TOKEN_EXPIRY_SKEW_MS;
    expect(auth.hasValidAccessToken()).toBe(false);
    expect(auth.getAccessToken()).toBeNull();
  });

  it("ポップアップ閉鎖やアクセス拒否を型付きエラーへ分類する", async () => {
    const closedMock = createMockOAuth2({
      onRequest: (_cb, errCb) => {
        errCb?.({ type: "popup_closed" });
      },
    });
    const authClosed = createGoogleAuthClient({
      clientId: "client-id",
      loadScript: async () => {},
      getOAuth2: () => closedMock.oauth2,
    });
    await expect(authClosed.requestAccessToken()).rejects.toMatchObject({
      code: "cancelled",
    });

    const deniedMock = createMockOAuth2({
      onRequest: (cb) => {
        cb({ error: "access_denied" });
      },
    });
    const authDenied = createGoogleAuthClient({
      clientId: "client-id",
      loadScript: async () => {},
      getOAuth2: () => deniedMock.oauth2,
    });
    await expect(authDenied.requestAccessToken()).rejects.toMatchObject({
      code: "access_denied",
    });
  });

  it("invalidateToken / signOut でメモリトークンを破棄し、signOut 時は revoke を呼ぶ", async () => {
    const mock = createMockOAuth2({
      onRequest: (cb) => {
        cb({ access_token: "token-abc", expires_in: 3600 });
      },
    });
    const auth = createGoogleAuthClient({
      clientId: "client-id",
      loadScript: async () => {},
      getOAuth2: () => mock.oauth2,
    });

    await auth.requestAccessToken();
    await auth.signOut();
    expect(mock.revoke).toHaveBeenCalledWith("token-abc", expect.any(Function));
    expect(auth.getAccessToken()).toBeNull();

    await auth.requestAccessToken();
    auth.invalidateToken();
    expect(auth.getAccessToken()).toBeNull();
  });
});
