import { pickOldestDriveEntry } from "../domain/syncMerge";

/** Google Drive REST API v3 エンドポイント */
export const DRIVE_API_BASE_URL = "https://www.googleapis.com/drive/v3" as const;
export const DRIVE_UPLOAD_BASE_URL = "https://www.googleapis.com/upload/drive/v3" as const;

/** Drive フォルダ・ファイル構成定数 */
export const PRIORGRAPH_ROOT_FOLDER_NAME = "priorgraph" as const;
export const PRIORGRAPH_GRAPHS_FOLDER_NAME = "graphs" as const;
export const KNOWN_CONCEPTS_FILE_NAME = "known_concepts.json" as const;

/** 同名フォルダ・他アプリ衝突対策の appProperties キー */
export const DRIVE_APP_PROPERTY_KEY = "priorgraphApp" as const;
export const DRIVE_APP_PROPERTY_VALUE = "priorgraph" as const;
export const DRIVE_KIND_PROPERTY_KEY = "priorgraphKind" as const;
export const DRIVE_GRAPH_ID_PROPERTY_KEY = "priorgraphGraphId" as const;

export const DRIVE_FOLDER_MIME_TYPE = "application/vnd.google-apps.folder" as const;
export const JSON_MIME_TYPE = "application/json" as const;

export type DriveKind = "root_folder" | "graphs_folder" | "known_concepts" | "graph";

/** Drive API エラーコード */
export type DriveApiErrorCode =
  | "auth_required"
  | "not_found"
  | "rate_limited"
  | "network"
  | "invalid_response"
  | "http_error";

/** Google Drive REST API v3 の型付きエラー */
export class DriveApiError extends Error {
  readonly status: number;
  readonly code: DriveApiErrorCode;

  constructor(code: DriveApiErrorCode, status: number, message: string) {
    super(message);
    this.name = "DriveApiError";
    this.code = code;
    this.status = status;
  }
}

/** Drive ファイル・フォルダメタデータ */
export interface DriveFileMeta {
  id: string;
  name: string;
  mimeType?: string;
  createdTime?: string;
  modifiedTime?: string;
  trashed?: boolean;
  parents?: string[];
  appProperties?: Record<string, string>;
}

/** graphs フォルダ配下のファイル一覧（重複時は最古 createdTime を採用済み） */
export interface DriveGraphFileEntry {
  graphId: string;
  file: DriveFileMeta;
}

/** createGoogleDriveClient の設定オプション */
export interface GoogleDriveClientOptions {
  getAccessToken: () => string | null;
  fetchImpl?: typeof fetch;
  maxRetries?: number;
  retryBaseDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

/** Drive 検索クエリ `q` のリテラル値を安全にエスケープする */
export function escapeDriveQueryValue(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll("'", "\\'");
}

/** フォルダ・JSON ファイル作成時の appProperties を生成する */
export function buildAppProperties(
  kind: DriveKind,
  extra?: { graphId?: string },
): Record<string, string> {
  const props: Record<string, string> = {
    [DRIVE_APP_PROPERTY_KEY]: DRIVE_APP_PROPERTY_VALUE,
    [DRIVE_KIND_PROPERTY_KEY]: kind,
  };
  if (extra?.graphId) {
    props[DRIVE_GRAPH_ID_PROPERTY_KEY] = extra.graphId;
  }
  return props;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    globalThis.setTimeout(resolve, ms);
  });
}

function buildMultipartBody(
  metadata: Record<string, unknown>,
  jsonContent: string,
  boundary: string,
): string {
  return [
    `--${boundary}`,
    "Content-Type: application/json; charset=UTF-8",
    "",
    JSON.stringify(metadata),
    `--${boundary}`,
    "Content-Type: application/json; charset=UTF-8",
    "",
    jsonContent,
    `--${boundary}--`,
    "",
  ].join("\r\n");
}

function createSafeBoundary(payload: string): string {
  let boundary = `priorgraph_${crypto.randomUUID().replaceAll("-", "")}`;
  while (payload.includes(boundary)) {
    boundary = `priorgraph_${crypto.randomUUID().replaceAll("-", "")}`;
  }
  return boundary;
}

interface DriveErrorBody {
  error?: {
    message?: string;
    errors?: Array<{ reason?: string; message?: string }>;
  };
}

async function parseDriveErrorResponse(response: Response): Promise<DriveApiError> {
  const status = response.status;
  let errorBody: DriveErrorBody | null = null;
  try {
    errorBody = (await response.json()) as DriveErrorBody;
  } catch {
    errorBody = null;
  }

  const reason = errorBody?.error?.errors?.[0]?.reason;
  const serverMessage = errorBody?.error?.message ?? response.statusText ?? `HTTP ${status}`;

  if (status === 401) {
    return new DriveApiError(
      "auth_required",
      status,
      `Google Drive 認証が失効しました (${status})`,
    );
  }
  if (status === 404) {
    return new DriveApiError(
      "not_found",
      status,
      `Google Drive ファイルが見つかりません: ${serverMessage}`,
    );
  }
  if (status === 403) {
    if (reason === "rateLimitExceeded" || reason === "userRateLimitExceeded") {
      return new DriveApiError(
        "rate_limited",
        status,
        "Google Drive のリクエスト上限に達しました。",
      );
    }
    if (reason === "insufficientPermissions" || reason === "authError") {
      return new DriveApiError(
        "auth_required",
        status,
        "Google Drive へのアクセス権限が不足しています。",
      );
    }
  }
  if (status === 429) {
    return new DriveApiError("rate_limited", status, "Google Drive のリクエスト上限に達しました。");
  }
  return new DriveApiError(
    "http_error",
    status,
    `Google Drive API エラー (${status}): ${serverMessage}`,
  );
}

/** Drive API のファイルリスト応答の型 */
interface DriveFilesListResponse {
  files?: DriveFileMeta[];
  nextPageToken?: string;
}

function matchesAppKind(meta: DriveFileMeta, expectedKind: DriveKind): boolean {
  const props = meta.appProperties;
  if (!props) {
    return false;
  }
  return (
    props[DRIVE_APP_PROPERTY_KEY] === DRIVE_APP_PROPERTY_VALUE &&
    props[DRIVE_KIND_PROPERTY_KEY] === expectedKind
  );
}

/**
 * Google Drive REST API v3 クライアントを生成する。
 * 同名フォルダ重複対策として appProperties を併用し、複数ヒット時は createdTime 最古を採用する。
 */
export function createGoogleDriveClient(options: GoogleDriveClientOptions) {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const maxRetries = options.maxRetries ?? 2;
  const retryBaseDelayMs = options.retryBaseDelayMs ?? 300;
  const sleep = options.sleep ?? defaultSleep;

  async function authorizedFetch(url: string, init: RequestInit = {}): Promise<Response> {
    const token = options.getAccessToken();
    if (!token) {
      throw new DriveApiError(
        "auth_required",
        401,
        "Google Drive のアクセストークンがありません。",
      );
    }

    const headers = new Headers(init.headers);
    headers.set("Authorization", `Bearer ${token}`);

    let attempt = 0;
    while (true) {
      let response: Response;
      try {
        response = await fetchImpl(url, { ...init, headers });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw new DriveApiError("network", 0, `Google Drive への通信に失敗しました: ${message}`);
      }

      if (response.ok) {
        return response;
      }

      const apiError = await parseDriveErrorResponse(response);
      const retryable =
        apiError.code === "rate_limited" || (apiError.status >= 500 && apiError.status < 600);
      if (!retryable || attempt >= maxRetries) {
        throw apiError;
      }

      attempt += 1;
      const retryAfterRaw = response.headers.get("Retry-After");
      const retryAfterSeconds = retryAfterRaw ? Number(retryAfterRaw) : Number.NaN;
      const delayMs =
        Number.isFinite(retryAfterSeconds) && retryAfterSeconds >= 0
          ? Math.min(retryAfterSeconds * 1000, 5000)
          : retryBaseDelayMs * 2 ** (attempt - 1);
      await sleep(delayMs);
    }
  }

  async function listAllFiles(query: string, fields: string): Promise<DriveFileMeta[]> {
    const collected: DriveFileMeta[] = [];
    let pageToken: string | undefined;

    do {
      const params = new URLSearchParams({
        q: query,
        spaces: "drive",
        pageSize: "100",
        fields: `nextPageToken,files(${fields})`,
      });
      if (pageToken) {
        params.set("pageToken", pageToken);
      }
      const response = await authorizedFetch(`${DRIVE_API_BASE_URL}/files?${params.toString()}`);
      const json = (await response.json()) as DriveFilesListResponse;
      if (Array.isArray(json.files)) {
        collected.push(...json.files);
      }
      pageToken = json.nextPageToken;
    } while (pageToken);

    return collected;
  }

  async function getFileMetadata(fileId: string): Promise<DriveFileMeta> {
    const params = new URLSearchParams({
      fields: "id,name,mimeType,createdTime,modifiedTime,trashed,parents,appProperties",
    });
    const response = await authorizedFetch(
      `${DRIVE_API_BASE_URL}/files/${encodeURIComponent(fileId)}?${params.toString()}`,
    );
    return (await response.json()) as DriveFileMeta;
  }

  async function verifyCachedEntry(
    cachedId: string | null | undefined,
    expectedKind: DriveKind,
    expectedParentId?: string,
  ): Promise<DriveFileMeta | null> {
    if (!cachedId) {
      return null;
    }
    try {
      const meta = await getFileMetadata(cachedId);
      if (meta.trashed === true) {
        return null;
      }
      if (!matchesAppKind(meta, expectedKind)) {
        return null;
      }
      if (expectedParentId && !meta.parents?.includes(expectedParentId)) {
        return null;
      }
      return meta;
    } catch (error) {
      if (error instanceof DriveApiError && error.code === "not_found") {
        return null;
      }
      throw error;
    }
  }

  async function findOrCreateFolder(params: {
    name: string;
    kind: "root_folder" | "graphs_folder";
    parentId?: string;
    cachedId?: string | null;
  }): Promise<DriveFileMeta> {
    const verified = await verifyCachedEntry(params.cachedId, params.kind, params.parentId);
    if (verified) {
      return verified;
    }

    const queryParts = [
      `mimeType = '${DRIVE_FOLDER_MIME_TYPE}'`,
      "trashed = false",
      `name = '${escapeDriveQueryValue(params.name)}'`,
      `appProperties has { key='${DRIVE_APP_PROPERTY_KEY}' and value='${DRIVE_APP_PROPERTY_VALUE}' }`,
      `appProperties has { key='${DRIVE_KIND_PROPERTY_KEY}' and value='${params.kind}' }`,
    ];
    if (params.parentId) {
      queryParts.push(`'${escapeDriveQueryValue(params.parentId)}' in parents`);
    }

    const matches = await listAllFiles(
      queryParts.join(" and "),
      "id,name,mimeType,createdTime,modifiedTime,parents,appProperties",
    );
    const oldest = pickOldestDriveEntry(matches);
    if (oldest) {
      return oldest;
    }

    const createMetadata: Record<string, unknown> = {
      name: params.name,
      mimeType: DRIVE_FOLDER_MIME_TYPE,
      appProperties: buildAppProperties(params.kind),
    };
    if (params.parentId) {
      createMetadata.parents = [params.parentId];
    }

    const query = new URLSearchParams({
      fields: "id,name,mimeType,createdTime,modifiedTime,parents,appProperties",
    });
    const response = await authorizedFetch(`${DRIVE_API_BASE_URL}/files?${query.toString()}`, {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=UTF-8" },
      body: JSON.stringify(createMetadata),
    });
    return (await response.json()) as DriveFileMeta;
  }

  async function findOrCreateRootFolder(cachedId?: string | null): Promise<DriveFileMeta> {
    return findOrCreateFolder({
      name: PRIORGRAPH_ROOT_FOLDER_NAME,
      kind: "root_folder",
      cachedId,
    });
  }

  async function findOrCreateGraphsFolder(
    rootFolderId: string,
    cachedId?: string | null,
  ): Promise<DriveFileMeta> {
    return findOrCreateFolder({
      name: PRIORGRAPH_GRAPHS_FOLDER_NAME,
      kind: "graphs_folder",
      parentId: rootFolderId,
      cachedId,
    });
  }

  async function findKnownConceptsFile(
    rootFolderId: string,
    cachedId?: string | null,
  ): Promise<DriveFileMeta | null> {
    const verified = await verifyCachedEntry(cachedId, "known_concepts", rootFolderId);
    if (verified) {
      return verified;
    }

    const queryParts = [
      `'${escapeDriveQueryValue(rootFolderId)}' in parents`,
      "trashed = false",
      `name = '${escapeDriveQueryValue(KNOWN_CONCEPTS_FILE_NAME)}'`,
      `appProperties has { key='${DRIVE_APP_PROPERTY_KEY}' and value='${DRIVE_APP_PROPERTY_VALUE}' }`,
      `appProperties has { key='${DRIVE_KIND_PROPERTY_KEY}' and value='known_concepts' }`,
    ];

    const matches = await listAllFiles(
      queryParts.join(" and "),
      "id,name,mimeType,createdTime,modifiedTime,parents,appProperties",
    );
    return pickOldestDriveEntry(matches);
  }

  async function listGraphFiles(graphsFolderId: string): Promise<Map<string, DriveFileMeta>> {
    const queryParts = [
      `'${escapeDriveQueryValue(graphsFolderId)}' in parents`,
      "trashed = false",
      `mimeType = '${JSON_MIME_TYPE}'`,
    ];
    const files = await listAllFiles(
      queryParts.join(" and "),
      "id,name,mimeType,createdTime,modifiedTime,parents,appProperties",
    );

    const grouped = new Map<string, DriveFileMeta[]>();
    for (const file of files) {
      const fromProp = file.appProperties?.[DRIVE_GRAPH_ID_PROPERTY_KEY];
      const graphId =
        fromProp && fromProp.length > 0
          ? fromProp
          : file.name.endsWith(".json")
            ? file.name.slice(0, -".json".length)
            : null;
      if (!graphId) {
        continue;
      }
      const list = grouped.get(graphId);
      if (list) {
        list.push(file);
      } else {
        grouped.set(graphId, [file]);
      }
    }

    const canonical = new Map<string, DriveFileMeta>();
    for (const [graphId, candidates] of grouped.entries()) {
      const oldest = pickOldestDriveEntry(candidates);
      if (oldest) {
        canonical.set(graphId, oldest);
      }
    }
    return canonical;
  }

  async function downloadJsonFile(fileId: string): Promise<unknown> {
    const response = await authorizedFetch(
      `${DRIVE_API_BASE_URL}/files/${encodeURIComponent(fileId)}?alt=media`,
    );
    try {
      return await response.json();
    } catch {
      throw new DriveApiError("invalid_response", response.status, "JSON の解析に失敗しました。");
    }
  }

  async function createJsonFile(params: {
    parentId: string;
    name: string;
    data: unknown;
    kind: "known_concepts" | "graph";
    graphId?: string;
  }): Promise<DriveFileMeta> {
    const jsonContent = JSON.stringify(params.data);
    const boundary = createSafeBoundary(jsonContent);
    const metadata: Record<string, unknown> = {
      name: params.name,
      parents: [params.parentId],
      mimeType: JSON_MIME_TYPE,
      appProperties: buildAppProperties(params.kind, { graphId: params.graphId }),
    };

    const query = new URLSearchParams({
      uploadType: "multipart",
      fields: "id,name,mimeType,createdTime,modifiedTime,parents,appProperties",
    });
    const response = await authorizedFetch(`${DRIVE_UPLOAD_BASE_URL}/files?${query.toString()}`, {
      method: "POST",
      headers: {
        "Content-Type": `multipart/related; boundary=${boundary}`,
      },
      body: buildMultipartBody(metadata, jsonContent, boundary),
    });
    return (await response.json()) as DriveFileMeta;
  }

  async function updateJsonFile(fileId: string, data: unknown): Promise<DriveFileMeta> {
    const query = new URLSearchParams({
      uploadType: "media",
      fields: "id,name,mimeType,createdTime,modifiedTime,parents,appProperties",
    });
    const response = await authorizedFetch(
      `${DRIVE_UPLOAD_BASE_URL}/files/${encodeURIComponent(fileId)}?${query.toString()}`,
      {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json; charset=UTF-8",
        },
        body: JSON.stringify(data),
      },
    );
    return (await response.json()) as DriveFileMeta;
  }

  async function trashFile(fileId: string): Promise<void> {
    await authorizedFetch(`${DRIVE_API_BASE_URL}/files/${encodeURIComponent(fileId)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json; charset=UTF-8" },
      body: JSON.stringify({ trashed: true }),
    });
  }

  return {
    getFileMetadata,
    findOrCreateRootFolder,
    findOrCreateGraphsFolder,
    findKnownConceptsFile,
    listGraphFiles,
    downloadJsonFile,
    createJsonFile,
    updateJsonFile,
    trashFile,
  };
}

export type GoogleDriveClient = ReturnType<typeof createGoogleDriveClient>;
