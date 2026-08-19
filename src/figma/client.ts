import { FigmaApiError } from "../shared/errors.js";
import type {
  FigmaClientOptions,
  FigmaImageExportResult,
  FigmaNode,
  FigmaUrlParams,
  FetchLike,
  UnknownRecord,
} from "../shared/types.js";

const DEFAULT_BASE_URL = "https://api.figma.com";
const DEFAULT_TIMEOUT_MS = 30_000;
const FILE_TIMEOUT_MS = 90_000;
const CDN_TIMEOUT_MS = 60_000;

type RequestParamValue = string | number | boolean | null | undefined;
type RequestParams = Record<string, RequestParamValue>;

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * 解析 Figma URL,提取 fileKey 与 nodeId。
 * 支持:
 *   https://www.figma.com/file/:key/:title?node-id=123-456
 *   https://www.figma.com/design/:key/:title?node-id=123-456
 *   https://www.figma.com/proto/:key/:title?node-id=123-456
 *   https://www.figma.com/board/:key
 *   或直接传入 fileKey
 *
 * UI 格式 node-id 用 "-" 分隔,API 用 ":" 分隔,这里统一转成 API 格式。
 */
export function parseFigmaUrl(input: string): FigmaUrlParams {
  const rawUrl = input.trim();
  if (!rawUrl) {
    throw new Error("Figma URL is required");
  }

  let fileKey: string | undefined;
  let nodeUrlId: string | undefined;
  let nodeName: string | undefined;

  if (/^https?:\/\//i.test(rawUrl)) {
    const parsed = new URL(rawUrl);
    const segments = parsed.pathname.split("/").filter(Boolean);

    const routeIndex = segments.findIndex((s) =>
      ["file", "design", "proto", "board"].includes(s.toLowerCase()),
    );

    if (routeIndex >= 0 && segments[routeIndex + 1]) {
      fileKey = segments[routeIndex + 1];
    } else if (segments.length > 0) {
      fileKey = segments[0];
    }

    const nodeIdRaw =
      parsed.searchParams.get("node-id") ??
      parsed.searchParams.get("node") ??
      parsed.searchParams.get("node-id") ??
      undefined;
    if (nodeIdRaw) {
      nodeUrlId = nodeIdRaw;
    }

    nodeName = parsed.searchParams.get("node-name") ?? undefined;
  } else {
    // 纯 fileKey
    fileKey = rawUrl;
  }

  if (!fileKey) {
    throw new Error("URL parsing failed: missing Figma fileKey");
  }

  const nodeId = nodeUrlId
    ? nodeUrlId.includes(":")
      ? nodeUrlId
      : nodeUrlId.replace(/-/g, ":")
    : undefined;

  return {
    rawUrl,
    fileKey,
    nodeId,
    nodeUrlId,
    nodeName,
  };
}

export class FigmaClient {
  readonly baseUrl: string;
  private readonly token?: string;
  private readonly fetchImpl: FetchLike;

  constructor(options: FigmaClientOptions = {}) {
    this.baseUrl = options.baseUrl ?? DEFAULT_BASE_URL;
    this.token = options.token;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  private buildHeaders(): Record<string, string> {
    return {
      "X-Figma-Token": this.token ?? "",
      Accept: "application/json",
      "User-Agent": "figma-code-mcp/1.0.0",
    };
  }

  private toUrl(resource: string, params?: RequestParams): URL {
    const url =
      resource.startsWith("http://") || resource.startsWith("https://")
        ? new URL(resource)
        : new URL(resource, this.baseUrl);

    for (const [key, value] of Object.entries(params ?? {})) {
      if (value === undefined || value === null || value === "") {
        continue;
      }
      url.searchParams.set(key, String(value));
    }

    return url;
  }

  private async requestJson<T>(
    resource: string,
    params?: RequestParams,
    timeoutMs?: number,
  ): Promise<T> {
    const url = this.toUrl(resource, params);
    const response = await this.fetchImpl(url, {
      headers: this.buildHeaders(),
      signal: AbortSignal.timeout(timeoutMs ?? DEFAULT_TIMEOUT_MS),
    });

    if (!response.ok) {
      let errMsg = `Figma API request failed with status ${response.status}`;
      try {
        const body = (await response.json()) as unknown;
        if (isRecord(body)) {
          const err = body.err ?? body.message ?? body.error;
          if (typeof err === "string" && err) {
            errMsg = err;
          }
        }
      } catch {
        // ignore body parse error
      }
      throw new FigmaApiError(errMsg, {
        statusCode: response.status,
        requestUrl: url.toString(),
      });
    }

    return response.json() as Promise<T>;
  }

  /** GET /v1/files/:key — 获取文件完整 node tree */
  async getFile(
    fileKey: string,
    opts: { depth?: number; ids?: string[] } = {},
  ): Promise<{ document: FigmaNode; name?: string; lastModified?: string; version?: string }> {
    return this.requestJson(
      `/v1/files/${fileKey}`,
      {
        depth: opts.depth,
        ids: opts.ids?.join(","),
      },
      FILE_TIMEOUT_MS,
    );
  }

  /** GET /v1/files/:key/nodes?ids= — 获取特定节点 */
  async getNodes(
    fileKey: string,
    nodeIds: string[],
    opts: { depth?: number } = {},
  ): Promise<{ nodes: Record<string, { document: FigmaNode }> }> {
    return this.requestJson(
      `/v1/files/${fileKey}/nodes`,
      {
        ids: nodeIds.join(","),
        depth: opts.depth,
      },
      FILE_TIMEOUT_MS,
    );
  }

  /** GET /v1/images/:key — 按 node id 导出 png/svg/jpg,返回临时 S3 URL */
  async exportImages(
    fileKey: string,
    nodeIds: string[],
    opts: { format?: "png" | "svg" | "jpg"; scale?: number; svgIncludeId?: boolean } = {},
  ): Promise<FigmaImageExportResult> {
    return this.requestJson<FigmaImageExportResult>(`/v1/images/${fileKey}`, {
      ids: nodeIds.join(","),
      format: opts.format ?? "png",
      scale: opts.scale,
      svg_include_id: opts.svgIncludeId ? "true" : undefined,
    });
  }

  /** GET /v1/me — 校验 token */
  async getMe(): Promise<UnknownRecord> {
    return this.requestJson<UnknownRecord>("/v1/me");
  }

  /** 下载图片字节(S3,无需 token) */
  async fetchBytes(url: string, timeoutMs?: number): Promise<Uint8Array> {
    const response = await this.fetchImpl(url, {
      signal: AbortSignal.timeout(timeoutMs ?? CDN_TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new FigmaApiError(`Image download failed with status ${response.status}`, {
        requestUrl: url,
      });
    }
    return new Uint8Array(await response.arrayBuffer());
  }
}
