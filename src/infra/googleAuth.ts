/** Google Drive 最小権限スコープ（本アプリが作成・開いたファイルのみ） */
export const GOOGLE_DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file" as const;

/** Google Identity Services (GIS) クライアントスクリプト URL */
export const GIS_SCRIPT_URL = "https://accounts.google.com/gsi/client" as const;

/** トークン失効前の安全マージン（ミリ秒） */
export const TOKEN_EXPIRY_SKEW_MS = 60 * 1000;

/** Google Auth エラー種別 */
export type GoogleAuthErrorCode =
  | "not_configured"
  | "script_load_failed"
  | "cancelled"
  | "access_denied"
  | "auth_error";

/** Google Identity Services 認証エラー */
export class GoogleAuthError extends Error {
  readonly code: GoogleAuthErrorCode;

  constructor(code: GoogleAuthErrorCode, message: string) {
    super(message);
    this.name = "GoogleAuthError";
    this.code = code;
  }
}

/** GIS TokenResponse の最小型定義 */
export interface GisTokenResponse {
  access_token?: string;
  expires_in?: number | string;
  error?: string;
  error_description?: string;
  scope?: string;
}

/** GIS error_callback 応答の最小型定義 */
export interface GisTokenClientError {
  type?: string;
  message?: string;
}

/** GIS TokenClient の最小型定義 */
export interface GisTokenClient {
  requestAccessToken: (overrideConfig?: { prompt?: string }) => void;
}

/** window.google.accounts.oauth2 の最小型定義 */
export interface GisOAuth2Namespace {
  initTokenClient: (config: {
    client_id: string;
    scope: string;
    callback: (response: GisTokenResponse) => void;
    error_callback?: (error: GisTokenClientError) => void;
  }) => GisTokenClient;
  revoke: (token: string, done?: () => void) => void;
}

/** トークン取得オプション */
export interface RequestAccessTokenOptions {
  /** GIS requestAccessToken の prompt 指定（再認証・初回接続時など） */
  prompt?: "" | "consent" | "select_account";
}

/** Google Auth クライアントの公開インターフェース */
export interface GoogleAuthClient {
  isConfigured: () => boolean;
  getAccessToken: () => string | null;
  hasValidAccessToken: () => boolean;
  requestAccessToken: (options?: RequestAccessTokenOptions) => Promise<string>;
  invalidateToken: () => void;
  signOut: () => Promise<void>;
}

/** createGoogleAuthClient の依存注入オプション */
export interface GoogleAuthClientOptions {
  clientId?: string | null;
  loadScript?: () => Promise<void>;
  getOAuth2?: () => GisOAuth2Namespace | null;
  now?: () => number;
}

interface GoogleWindowLike {
  google?: {
    accounts?: {
      oauth2?: GisOAuth2Namespace;
    };
  };
}

let cachedScriptLoadPromise: Promise<void> | null = null;

/**
 * 環境変数から Google OAuth Client ID を取得する。
 * 空文字や未設定の場合は null を返す。
 */
export function getConfiguredGoogleClientId(): string | null {
  const raw = import.meta.env.VITE_GOOGLE_CLIENT_ID;
  const trimmed = raw?.trim() ?? "";
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Google OAuth Client ID が設定済みかどうかを返す。
 */
export function isGoogleAuthConfigured(
  clientId: string | null | undefined = getConfiguredGoogleClientId(),
): boolean {
  return typeof clientId === "string" && clientId.trim().length > 0;
}

function getDefaultOAuth2(): GisOAuth2Namespace | null {
  if (typeof window === "undefined") {
    return null;
  }
  const win = window as unknown as GoogleWindowLike;
  return win.google?.accounts?.oauth2 ?? null;
}

/**
 * GIS スクリプトをオンデマンドで読み込む。
 * 初期表示・オフライン PWA 起動を妨げないようサインイン操作時まで遅延する。
 * 読み込み失敗時はキャッシュを破棄し、オンライン復帰後に再試行可能にする。
 */
export function loadGisScript(timeoutMs: number = 15_000): Promise<void> {
  if (getDefaultOAuth2() !== null) {
    return Promise.resolve();
  }
  if (typeof document === "undefined") {
    return Promise.reject(
      new GoogleAuthError("script_load_failed", "ブラウザ環境外では Google 認証を利用できません。"),
    );
  }
  if (cachedScriptLoadPromise !== null) {
    return cachedScriptLoadPromise;
  }

  const promise = new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(`script[src="${GIS_SCRIPT_URL}"]`);
    const script = existing ?? document.createElement("script");
    let settled = false;

    const cleanup = () => {
      window.clearTimeout(timer);
      script.removeEventListener("load", handleLoad);
      script.removeEventListener("error", handleError);
    };

    const fail = (message: string) => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      cachedScriptLoadPromise = null;
      if (!existing && script.parentNode) {
        script.parentNode.removeChild(script);
      }
      reject(new GoogleAuthError("script_load_failed", message));
    };

    const handleLoad = () => {
      if (settled) {
        return;
      }
      if (getDefaultOAuth2() === null) {
        fail("Google Identity Services の初期化に失敗しました。");
        return;
      }
      settled = true;
      cleanup();
      resolve();
    };

    const handleError = () => {
      fail("Google 認証スクリプトの読み込みに失敗しました。通信環境を確認してください。");
    };

    const timer = window.setTimeout(() => {
      fail("Google 認証スクリプトの読み込みがタイムアウトしました。");
    }, timeoutMs);

    script.addEventListener("load", handleLoad);
    script.addEventListener("error", handleError);

    if (!existing) {
      script.src = GIS_SCRIPT_URL;
      script.async = true;
      script.defer = true;
      document.head.appendChild(script);
    }
  });

  cachedScriptLoadPromise = promise;
  return promise;
}

function mapGisError(errorCode: string | undefined, description?: string): GoogleAuthError {
  if (errorCode === "access_denied") {
    return new GoogleAuthError("access_denied", "Google Drive へのアクセスが拒否されました。");
  }
  if (errorCode === "popup_closed" || errorCode === "popup_closed_by_user") {
    return new GoogleAuthError("cancelled", "Google 認証ウィンドウが閉じられました。");
  }
  return new GoogleAuthError(
    "auth_error",
    description && description.trim().length > 0
      ? `Google 認証に失敗しました: ${description}`
      : "Google 認証に失敗しました。",
  );
}

/**
 * メモリ保持専用の GIS OAuth アクセストークン管理クライアントを生成する。
 * XSS リスク低減のため、アクセストークンは localStorage / IndexedDB に永続化しない。
 */
export function createGoogleAuthClient(options: GoogleAuthClientOptions = {}): GoogleAuthClient {
  const resolveClientId = () => {
    const raw = options.clientId === undefined ? getConfiguredGoogleClientId() : options.clientId;
    const trimmed = raw?.trim() ?? "";
    return trimmed.length > 0 ? trimmed : null;
  };
  const loadScript = options.loadScript ?? loadGisScript;
  const getOAuth2 = options.getOAuth2 ?? getDefaultOAuth2;
  const now = options.now ?? (() => Date.now());

  let accessToken: string | null = null;
  let expiresAtMs = 0;
  let inFlightTokenRequest: Promise<string> | null = null;

  const isTokenFresh = (): boolean => {
    return accessToken !== null && now() < expiresAtMs;
  };

  return {
    isConfigured(): boolean {
      return resolveClientId() !== null;
    },

    getAccessToken(): string | null {
      if (!isTokenFresh()) {
        accessToken = null;
        expiresAtMs = 0;
        return null;
      }
      return accessToken;
    },

    hasValidAccessToken(): boolean {
      return isTokenFresh();
    },

    async requestAccessToken(reqOptions: RequestAccessTokenOptions = {}): Promise<string> {
      const clientId = resolveClientId();
      if (clientId === null) {
        throw new GoogleAuthError(
          "not_configured",
          "Google Client ID（VITE_GOOGLE_CLIENT_ID）が未設定です。",
        );
      }

      if (inFlightTokenRequest !== null) {
        return inFlightTokenRequest;
      }

      const task = (async () => {
        await loadScript();
        const oauth2 = getOAuth2();
        if (oauth2 === null) {
          throw new GoogleAuthError(
            "script_load_failed",
            "Google Identity Services を取得できませんでした。",
          );
        }

        return new Promise<string>((resolve, reject) => {
          let settled = false;

          const finishResolve = (token: string) => {
            if (settled) {
              return;
            }
            settled = true;
            resolve(token);
          };

          const finishReject = (error: GoogleAuthError) => {
            if (settled) {
              return;
            }
            settled = true;
            reject(error);
          };

          try {
            const tokenClient = oauth2.initTokenClient({
              client_id: clientId,
              scope: GOOGLE_DRIVE_SCOPE,
              callback: (response) => {
                if (response.error) {
                  finishReject(mapGisError(response.error, response.error_description));
                  return;
                }
                const token = response.access_token?.trim() ?? "";
                if (token.length === 0) {
                  finishReject(
                    new GoogleAuthError("auth_error", "アクセストークンを取得できませんでした。"),
                  );
                  return;
                }
                const parsedExpires = Number(response.expires_in);
                const ttlMs =
                  Number.isFinite(parsedExpires) && parsedExpires > 0
                    ? parsedExpires * 1000
                    : 3600 * 1000;
                accessToken = token;
                expiresAtMs = now() + Math.max(0, ttlMs - TOKEN_EXPIRY_SKEW_MS);
                finishResolve(token);
              },
              error_callback: (err) => {
                finishReject(mapGisError(err.type, err.message));
              },
            });

            tokenClient.requestAccessToken(
              reqOptions.prompt !== undefined ? { prompt: reqOptions.prompt } : undefined,
            );
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            finishReject(
              new GoogleAuthError("auth_error", `Google 認証の起動に失敗しました: ${message}`),
            );
          }
        });
      })();

      inFlightTokenRequest = task;
      try {
        return await task;
      } finally {
        if (inFlightTokenRequest === task) {
          inFlightTokenRequest = null;
        }
      }
    },

    invalidateToken(): void {
      accessToken = null;
      expiresAtMs = 0;
    },

    async signOut(): Promise<void> {
      const tokenToRevoke = accessToken;
      accessToken = null;
      expiresAtMs = 0;

      if (!tokenToRevoke) {
        return;
      }
      const oauth2 = getOAuth2();
      if (oauth2 === null) {
        return;
      }
      await new Promise<void>((resolve) => {
        try {
          oauth2.revoke(tokenToRevoke, () => resolve());
        } catch {
          resolve();
        }
      });
    },
  };
}
