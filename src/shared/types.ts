// ============================================================
// JSON 基础类型
// ============================================================
export type JsonPrimitive = string | number | boolean | null;

export type JsonValue = JsonPrimitive | JsonObject | JsonValue[];

export interface JsonObject {
  [key: string]: JsonValue;
}

export type UnknownRecord = Record<string, unknown>;

// ============================================================
// MCP 工具结果
// ============================================================
export interface ToolTextContent {
  type: "text";
  text: string;
}

export interface ToolImageContent {
  type: "image";
  data: string;
  mimeType: string;
}

export type ToolContent = ToolTextContent | ToolImageContent;

export interface ToolExecutionResult {
  [key: string]: unknown;
  content: ToolContent[];
  structuredContent?: JsonObject;
  isError?: boolean;
}

// ============================================================
// 应用配置
// ============================================================
export interface AppConfig {
  serverName: string;
  serverVersion: string;
  figmaBaseUrl: string;
  outputDir: string;
  requestTimeoutMs: number;
  exportScale: number;
  logLevel: "debug" | "info" | "warn" | "error";
  figmaToken?: string;
}

// ============================================================
// Figma URL 解析
// ============================================================
export interface FigmaUrlParams {
  rawUrl: string;
  fileKey: string;
  /** API 格式 123:456 */
  nodeId?: string;
  /** UI 格式 123-456 */
  nodeUrlId?: string;
  nodeName?: string;
}

// ============================================================
// Figma 节点(松散类型,Figma node 字段较多,用 UnknownRecord 扩展)
// ============================================================
export interface FigmaRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface FigmaColor {
  r: number;
  g: number;
  b: number;
  a: number;
}

export interface FigmaNode extends UnknownRecord {
  id?: string;
  name?: string;
  type?: string;
  visible?: boolean;
  opacity?: number;
  children?: FigmaNode[];
  absoluteBoundingBox?: { x: number; y: number; width: number; height: number };
  absoluteRenderBounds?: { x: number; y: number; width: number; height: number };
  fills?: unknown[];
  strokes?: unknown[];
  strokeWeight?: number;
  strokeAlign?: string;
  effects?: unknown[];
  cornerRadius?: number;
  rectangleCornerRadii?: number[];
  clipsContent?: boolean;
  layoutMode?: string;
  primaryAxisSizingMode?: string;
  counterAxisSizingMode?: string;
  primaryAxisAlignItems?: string;
  counterAxisAlignItems?: string;
  itemSpacing?: number;
  paddingLeft?: number;
  paddingRight?: number;
  paddingTop?: number;
  paddingBottom?: number;
  layoutWrap?: string;
  exportSettings?: unknown[];
  characters?: string;
  style?: UnknownRecord;
}

// ============================================================
// list 模式
// ============================================================
export interface FigmaFrameSummary {
  index: number;
  id: string;
  name: string;
  type: string;
  width?: number;
  height?: number;
  pageName?: string;
}

export interface FigmaFrameListResult {
  status: "success";
  fileName?: string;
  fileKey: string;
  totalFrames: number;
  frames: FigmaFrameSummary[];
}

// ============================================================
// slices 模式
// ============================================================
export type FigmaSliceFormat = "png" | "svg" | "jpg";

export interface FigmaSliceInfo {
  id: string;
  name: string;
  type?: string;
  format: FigmaSliceFormat;
  /** Figma 返回的临时 S3 URL */
  exportUrl: string;
  /** 下载到本地的相对路径 */
  localPath?: string;
  size?: string;
  width?: number;
  height?: number;
  layerPath: string;
  downloaded?: boolean;
  error?: string;
}

export interface FigmaSlicesResult {
  fileKey: string;
  frameName: string;
  totalSlices: number;
  outputDir: string;
  slices: FigmaSliceInfo[];
}

// ============================================================
// analyze 模式
// ============================================================
export interface FigmaDesignHtmlResult {
  success: boolean;
  frameName: string;
  htmlCode?: string;
  imageUrlMapping?: Record<string, string>;
  layoutSummary?: string;
  layerTree?: string;
  designTokens?: string;
  error?: string;
}

export interface FigmaDesignAnalysisResult {
  status: "success";
  fileKey: string;
  frameName: string;
  htmlCode?: string;
  imageUrlMapping?: Record<string, string>;
  layoutSummary?: string;
  layerTree?: string;
  designTokens?: string;
}

// ============================================================
// 图片导出
// ============================================================
export interface FigmaImageExportResult {
  images: Record<string, string | null>;
}

// ============================================================
// 客户端
// ============================================================
export type FetchLike = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export interface FigmaClientOptions {
  baseUrl?: string;
  token?: string;
  fetchImpl?: FetchLike;
}
