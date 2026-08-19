import { writeFile } from "node:fs/promises";
import path from "node:path";

import { mapConcurrent, withRetry } from "../shared/concurrency.js";
import { ensureDirectory, ensureParentDir, resolveProjectPath } from "../shared/fs.js";
import { FigmaClient } from "./client.js";
import type {
  FigmaFrameListResult,
  FigmaFrameSummary,
  FigmaNode,
  FigmaSliceFormat,
  FigmaSliceInfo,
  FigmaSlicesResult,
  UnknownRecord,
} from "../shared/types.js";

// ============================================================
// 类型工具
// ============================================================
function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

function numberOrUndef(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

// ============================================================
// 顶层画面识别
// ============================================================
const FRAME_TYPES = new Set(["FRAME", "COMPONENT", "COMPONENT_SET", "SECTION"]);
const VECTOR_TYPES = new Set([
  "VECTOR",
  "LINE",
  "ELLIPSE",
  "STAR",
  "POLYGON",
  "REGULAR_POLYGON",
  "BOOLEAN_OPERATION",
  "SLICE",
]);

function isFrameType(type: string): boolean {
  return FRAME_TYPES.has(type);
}

function isVectorType(type: string): boolean {
  return VECTOR_TYPES.has(type);
}

function hasImageFill(node: FigmaNode): boolean {
  const fills = node.fills;
  if (!Array.isArray(fills)) return false;
  return fills.some((f) => isRecord(f) && f.type === "IMAGE" && f.visible !== false);
}

function hasExportSettings(node: FigmaNode): boolean {
  return Array.isArray(node.exportSettings) && node.exportSettings.length > 0;
}

function getNodeBox(node: FigmaNode): { width?: number; height?: number } {
  const raw = node.absoluteBoundingBox ?? node.absoluteRenderBounds;
  const box: UnknownRecord = isRecord(raw) ? raw : {};
  return {
    width: numberOrUndef(box.width),
    height: numberOrUndef(box.height),
  };
}

function sanitizeFileName(name: string): string {
  return name.replace(/[/\\:*?"<>|]/g, "_").replace(/\s+/g, "_").slice(0, 80) || "slice";
}

// ============================================================
// list 模式:列出文件所有顶层画面
// ============================================================
export async function listFrames(
  client: FigmaClient,
  fileKey: string,
): Promise<FigmaFrameListResult> {
  const file = await client.getFile(fileKey, { depth: 2 });
  const frames: FigmaFrameSummary[] = [];
  let index = 1;

  const walk = (node: FigmaNode, pageName?: string): void => {
    if (!isRecord(node) || node.visible === false) return;
    const type = String(node.type ?? "");
    const children = Array.isArray(node.children) ? node.children : [];

    if (type === "CANVAS") {
      for (const child of children) {
        walk(child, String(node.name ?? ""));
      }
      return;
    }

    if (isFrameType(type)) {
      const box = getNodeBox(node);
      frames.push({
        index: index++,
        id: String(node.id ?? ""),
        name: String(node.name ?? `frame-${index}`),
        type,
        width: box.width !== undefined ? Math.round(box.width) : undefined,
        height: box.height !== undefined ? Math.round(box.height) : undefined,
        pageName,
      });
      return; // 顶层画面不再深入
    }

    for (const child of children) {
      walk(child, pageName);
    }
  };

  if (file.document) {
    walk(file.document);
  }

  return {
    status: "success",
    fileName: file.name,
    fileKey,
    totalFrames: frames.length,
    frames,
  };
}

// ============================================================
// 获取节点 tree
// ============================================================
export async function getNodeTree(
  client: FigmaClient,
  fileKey: string,
  nodeId?: string,
): Promise<{ node: FigmaNode; fileName?: string }> {
  if (nodeId) {
    const result = await client.getNodes(fileKey, [nodeId], { depth: 99 });
    const entry = result.nodes?.[nodeId];
    if (!entry?.document) {
      throw new Error(`Node ${nodeId} not found in file ${fileKey}`);
    }
    return { node: entry.document };
  }
  const file = await client.getFile(fileKey);
  return { node: file.document, fileName: file.name };
}

// ============================================================
// 切图节点识别
// ============================================================
interface SliceCandidate {
  node: FigmaNode;
  layerPath: string;
  format: FigmaSliceFormat;
  width?: number;
  height?: number;
}

function resolveFormat(node: FigmaNode, type: string): FigmaSliceFormat | undefined {
  // 1. 有 exportSettings:看第一个的 format
  if (hasExportSettings(node)) {
    const es = node.exportSettings?.[0];
    const fmt = isRecord(es) ? String(es.format ?? "PNG").toLowerCase() : "png";
    if (fmt === "svg") return "svg";
    if (fmt === "jpg") return "jpg";
    return "png";
  }
  // 2. 矢量节点 -> svg
  if (isVectorType(type)) return "svg";
  // 3. 含位图 fill -> png
  if (hasImageFill(node)) return "png";
  return undefined;
}

function collectSliceCandidates(
  node: FigmaNode,
  parentPath = "",
): SliceCandidate[] {
  const candidates: SliceCandidate[] = [];
  if (!isRecord(node) || node.visible === false) return candidates;

  const name = String(node.name ?? "");
  const currentPath = parentPath ? `${parentPath}/${name}` : name;
  const type = String(node.type ?? "");
  const box = getNodeBox(node);

  const format = resolveFormat(node, type);
  if (format) {
    candidates.push({
      node,
      layerPath: currentPath,
      format,
      width: box.width,
      height: box.height,
    });
    // 有 exportSettings 的容器节点整组导出,不再深入(避免子节点重复)
    if (hasExportSettings(node)) {
      return candidates;
    }
  }

  const children = Array.isArray(node.children) ? node.children : [];
  for (const child of children) {
    candidates.push(...collectSliceCandidates(child, currentPath));
  }

  return candidates;
}

// ============================================================
// slices 模式:导出 + 下载到本地
// ============================================================
export async function exportSlices(
  client: FigmaClient,
  fileKey: string,
  rootNodes: FigmaNode[],
  frameName: string,
  outputDir: string,
  scale: number,
): Promise<FigmaSlicesResult> {
  const candidates: SliceCandidate[] = [];
  for (const root of rootNodes) {
    // 根节点是 frame/容器时,自身不当切图(整图导出由 analyze 的封面负责),从子节点开始收集
    const rootType = String(root.type ?? "");
    if (isFrameType(rootType) || rootType === "GROUP") {
      const children = Array.isArray(root.children) ? root.children : [];
      for (const child of children) {
        candidates.push(...collectSliceCandidates(child, String(root.name ?? "")));
      }
    } else {
      candidates.push(...collectSliceCandidates(root));
    }
  }

  const absSliceDir = resolveProjectPath(outputDir, "slices");
  await ensureDirectory(absSliceDir);
  const slices: FigmaSliceInfo[] = [];

  if (candidates.length === 0) {
    return {
      fileKey,
      frameName,
      totalSlices: 0,
      outputDir: path.resolve(resolveProjectPath(outputDir)),
      slices,
    };
  }

  // 按 format 分组,每组一次 API 调用批量导出
  const byFormat = new Map<FigmaSliceFormat, SliceCandidate[]>();
  for (const c of candidates) {
    const list = byFormat.get(c.format) ?? [];
    list.push(c);
    byFormat.set(c.format, list);
  }

  for (const [format, group] of byFormat) {
    const ids = group.map((c) => String(c.node.id ?? ""));
    const exportResult = await withRetry(() =>
      client.exportImages(fileKey, ids, { format, scale }),
    );
    const urlMap = exportResult.images ?? {};

    await mapConcurrent(
      group,
      async (c) => {
        const id = String(c.node.id ?? "");
        const url = urlMap[id];
        const safeName = sanitizeFileName(String(c.node.name ?? id));
        const fileName = `${safeName}_${id.replace(/:/g, "-")}.${format}`;
        const absPath = path.join(absSliceDir, fileName);
        const relPath = `./slices/${fileName}`;

        const base: FigmaSliceInfo = {
          id,
          name: String(c.node.name ?? id),
          type: String(c.node.type ?? ""),
          format,
          exportUrl: url ?? "",
          localPath: relPath,
          size:
            c.width !== undefined && c.height !== undefined
              ? `${Math.round(c.width)}x${Math.round(c.height)}`
              : undefined,
          width: c.width !== undefined ? Math.round(c.width) : undefined,
          height: c.height !== undefined ? Math.round(c.height) : undefined,
          layerPath: c.layerPath,
          downloaded: false,
        };

        if (!url) {
          slices.push({ ...base, error: "Figma returned null export URL" });
          return;
        }

        try {
          const bytes = await withRetry(() => client.fetchBytes(url));
          await ensureParentDir(absPath);
          await writeFile(absPath, bytes);
          slices.push({ ...base, downloaded: true });
        } catch (err) {
          slices.push({
            ...base,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      },
      5,
    );
  }

  return {
    fileKey,
    frameName,
    totalSlices: slices.length,
    outputDir: path.resolve(resolveProjectPath(outputDir)),
    slices,
  };
}

/** analyze 模式用:仅导出+下载,返回 { localPath, exportUrl } 映射,供 HTML 引用 */
export async function exportAndDownloadAssets(
  client: FigmaClient,
  fileKey: string,
  rootNodes: FigmaNode[],
  outputDir: string,
  scale: number,
): Promise<{ mapping: Record<string, string>; slices: FigmaSliceInfo[] }> {
  const result = await exportSlices(client, fileKey, rootNodes, "", outputDir, scale);
  const mapping: Record<string, string> = {};
  for (const s of result.slices) {
    if (s.localPath && s.exportUrl) {
      mapping[s.localPath] = s.exportUrl;
    }
  }
  return { mapping, slices: result.slices };
}
