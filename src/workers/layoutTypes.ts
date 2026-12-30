import type { CanonicalId } from "../domain/schema";

/** レイアウト計算に渡すノード情報 */
export interface LayoutNodeInput {
  id: CanonicalId;
  width?: number;
  height?: number;
}

/** レイアウト計算に渡すエッジ情報 */
export interface LayoutEdgeInput {
  id: string;
  source: CanonicalId;
  target: CanonicalId;
}

/** ELK layered レイアウト方向 */
export type LayoutDirection = "RIGHT" | "LEFT" | "DOWN" | "UP";

/** レイアウト計算オプション */
export interface LayoutOptions {
  direction?: LayoutDirection;
  nodeNodeSpacing?: number;
  layerSpacing?: number;
  defaultNodeWidth?: number;
  defaultNodeHeight?: number;
}

/** デフォルトの ELK レイアウト設定（左から右の階層 DAG） */
export const DEFAULT_LAYOUT_OPTIONS = {
  direction: "RIGHT",
  nodeNodeSpacing: 48,
  layerSpacing: 96,
  defaultNodeWidth: 220,
  defaultNodeHeight: 76,
} as const satisfies Required<LayoutOptions>;

/** Web Worker へのレイアウト計算リクエスト */
export interface LayoutWorkerRequest {
  requestId: number;
  nodes: LayoutNodeInput[];
  edges: LayoutEdgeInput[];
  options?: LayoutOptions;
}

/** 配置済みノード座標 */
export interface LayoutNodePosition {
  id: CanonicalId;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** エッジ折れ線座標点 */
export interface LayoutEdgePoint {
  x: number;
  y: number;
}

/** 配置済みエッジ経路 */
export interface LayoutEdgeRoute {
  id: string;
  source: CanonicalId;
  target: CanonicalId;
  points: LayoutEdgePoint[];
}

/** レイアウト計算結果 */
export interface LayoutResult {
  requestId: number;
  nodes: Record<CanonicalId, LayoutNodePosition>;
  edges: Record<string, LayoutEdgeRoute>;
  width: number;
  height: number;
}

/** Web Worker からのレイアウト計算レスポンス */
export type LayoutWorkerResponse =
  | { type: "success"; requestId: number; result: LayoutResult }
  | { type: "error"; requestId: number; error: string };
