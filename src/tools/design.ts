import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import * as z from "zod/v4";

import { config } from "../config.js";
import { FigmaClient, parseFigmaUrl } from "../figma/client.js";
import {
  exportAndDownloadAssets,
  exportSlices,
  getNodeTree,
  listFrames,
} from "../figma/files.js";
import { mapConcurrent, withRetry } from "../shared/concurrency.js";
import { createToolResult } from "../shared/errors.js";
import type {
  FigmaFrameSummary,
  FigmaNode,
  JsonObject,
  ToolContent,
} from "../shared/types.js";
import { extractDesignTokens } from "../transform/design-tokens.js";
import { extractLayoutSummary } from "../transform/layout-summary.js";
import { extractLayerTree } from "../transform/layer-tree.js";
import { convertNodeToHtml, type NodeAssetInfo } from "../transform/node-to-html.js";

function inferMimeType(format: string): string {
  switch (format) {
    case "svg":
      return "image/svg+xml";
    case "jpg":
      return "image/jpeg";
    default:
      return "image/png";
  }
}

const DEFAULT_INCLUDE = ["html", "tokens", "layers", "image"] as const;
type IncludeOption = "html" | "image" | "tokens" | "layout" | "layers" | "slices";

interface FrameTarget {
  id: string;
  name: string;
}

async function resolveTargets(
  client: FigmaClient,
  fileKey: string,
  parsedNodeId: string | undefined,
  parsedNodeName: string | undefined,
  frame: string | undefined,
): Promise<FrameTarget[]> {
  // URL 里带 node-id:直接用
  if (parsedNodeId) {
    return [{ id: parsedNodeId, name: parsedNodeName ?? parsedNodeId }];
  }

  if (!frame) {
    return [];
  }

  // 需要 list 来匹配
  const listResult = await listFrames(client, fileKey);

  if (frame.toLowerCase() === "all") {
    return listResult.frames.map((f) => ({ id: f.id, name: f.name }));
  }

  const trimmed = frame.trim();
  const target = /^\d+$/.test(trimmed)
    ? listResult.frames.find((f) => f.index === Number(trimmed))
    : listResult.frames.find((f) => f.name === trimmed || f.id === trimmed);

  if (!target) {
    throw new Error(
      `Frame "${frame}" not found. Available: ${listResult.frames.map((f) => f.name).join(", ")}`,
    );
  }
  return [{ id: target.id, name: target.name }];
}

interface AnalyzeFrameResult {
  frameName: string;
  success: boolean;
  htmlCode?: string;
  imageUrlMapping?: Record<string, string>;
  layoutSummary?: string;
  layerTree?: string;
  designTokens?: string;
  slicesCount?: number;
  error?: string;
}

export function registerDesignTool(server: McpServer): void {
  server.registerTool(
    "figma_design",
    {
      description:
        "Unified Figma design tool. Supports listing, analyzing, extracting tokens, and exporting slices.\n\n" +
        "Modes:\n" +
        "  - list: List all top-level frames in the file\n" +
        "  - analyze: Full design restore to HTML+CSS, tokens, layout (default)\n" +
        "  - slices: Export slice/icon/image assets and download to local\n" +
        "  - tokens: Extract design tokens only (fonts, colors, shadows, etc.)\n\n" +
        "If the URL contains node-id, that frame is used directly. Otherwise pass frame (name/index/'all').",
      inputSchema: {
        url: z.string().min(1).describe("Figma file URL (supports /file, /design, /proto with node-id)."),
        mode: z.enum(["list", "analyze", "slices", "tokens"]).default("analyze").describe(
          "Operation mode. Default: analyze.",
        ),
        frame: z.string().optional().describe(
          "Target frame: node_id, name, index, or 'all'. Required for analyze/slices/tokens if URL has no node-id.",
        ),
        include: z.array(z.enum(["html", "image", "tokens", "layout", "layers", "slices"])).optional().describe(
          "Content to include in analyze mode. Default: ['html', 'tokens', 'layers', 'image'].",
        ),
        output_dir: z.string().optional().describe(
          "Directory to download slices/assets. Default: FIGMA_OUTPUT_DIR (figma-assets).",
        ),
        scale: z.number().optional().describe("Export scale. Default: 2."),
      },
    },
    async ({ url, mode, frame, include, output_dir, scale }) => {
      try {
        const client = new FigmaClient({ token: config.figmaToken });
        if (!config.figmaToken) {
          return createToolResult(
            "FIGMA_TOKEN is not configured. Set it in .env.",
            { status: "error" },
            true,
          );
        }

        const parsed = parseFigmaUrl(url);
        const exportScale = scale ?? config.exportScale;
        const outputDir = output_dir ?? config.outputDir;

        // === LIST MODE ===
        if (mode === "list") {
          const result = await listFrames(client, parsed.fileKey);
          return createToolResult(
            `Loaded ${result.totalFrames} frame(s)${result.fileName ? ` from ${result.fileName}` : ""}.`,
            result as unknown as JsonObject,
          );
        }

        // 其余模式需要目标 frame
        const targets = await resolveTargets(client, parsed.fileKey, parsed.nodeId, parsed.nodeName, frame);
        if (targets.length === 0) {
          return createToolResult(
            "frame is required for analyze/slices/tokens mode (or use a URL with node-id).",
            { status: "error", hint: "Run mode=list first, then pass frame name/index." },
            true,
          );
        }

        // === SLICES MODE ===
        if (mode === "slices") {
          const target = targets[0];
          const { node } = await withRetry(() => getNodeTree(client, parsed.fileKey, target.id));
          const result = await exportSlices(client, parsed.fileKey, [node], target.name, outputDir, exportScale);
          const summary =
            result.totalSlices === 0
              ? `No slice assets found in ${target.name}.`
              : `Exported ${result.totalSlices} slice(s) from ${target.name} to ${result.outputDir}.`;
          return createToolResult(summary, result as unknown as JsonObject);
        }

        // === TOKENS MODE ===
        if (mode === "tokens") {
          const tokenResults = await mapConcurrent(
            targets,
            async (target) => {
              const { node } = await withRetry(() => getNodeTree(client, parsed.fileKey, target.id));
              return { name: target.name, tokens: extractDesignTokens(node) };
            },
            5,
          );

          const sections: string[] = [];
          for (let i = 0; i < tokenResults.length; i++) {
            const r = tokenResults[i];
            if (r.status === "fulfilled") {
              sections.push(`--- ${r.value.name} ---`);
              sections.push(r.value.tokens || "(no tokens found)");
              sections.push("");
            } else {
              sections.push(`--- ${targets[i].name} ---`);
              sections.push(`Error: ${r.reason instanceof Error ? r.reason.message : String(r.reason)}`);
              sections.push("");
            }
          }
          return createToolResult(sections.join("\n").trim(), { status: "success" });
        }

        // === ANALYZE MODE ===
        const includeSet = new Set<IncludeOption>(
          (include as IncludeOption[] | undefined) ?? [...DEFAULT_INCLUDE],
        );

        const content: ToolContent[] = [];
        const frameResults: AnalyzeFrameResult[] = [];

        const processFrame = async (target: FrameTarget): Promise<{
          result: AnalyzeFrameResult;
          imageContent?: ToolContent;
        }> => {
          const { node } = await withRetry(() => getNodeTree(client, parsed.fileKey, target.id));
          const entry: AnalyzeFrameResult = { frameName: target.name, success: false };

          // 导出切图(HTML 引用 + 可选清单)
          const needAssets = includeSet.has("html") || includeSet.has("slices");
          const nodeAssets = new Map<string, NodeAssetInfo>();
          let slicesCount = 0;
          if (needAssets) {
            try {
              const { slices } = await exportAndDownloadAssets(
                client,
                parsed.fileKey,
                [node],
                outputDir,
                exportScale,
              );
              slicesCount = slices.length;
              for (const s of slices) {
                if (s.localPath && s.exportUrl) {
                  nodeAssets.set(s.id, { localPath: s.localPath, exportUrl: s.exportUrl });
                }
              }
            } catch {
              // 资源导出失败不阻断 HTML 生成
            }
          }

          // HTML
          if (includeSet.has("html")) {
            try {
              const { html, imageUrlMapping } = convertNodeToHtml(node, { nodeAssets });
              entry.success = true;
              entry.htmlCode = html;
              entry.imageUrlMapping = imageUrlMapping;
              entry.slicesCount = slicesCount;
              if (includeSet.has("layout")) {
                entry.layoutSummary = extractLayoutSummary(node);
              }
            } catch (error) {
              entry.error = error instanceof Error ? error.message : String(error);
            }
          }

          if (includeSet.has("tokens")) {
            entry.designTokens = extractDesignTokens(node);
          }
          if (includeSet.has("layers")) {
            entry.layerTree = extractLayerTree(node);
          }

          // 封面图(导出整个 frame 为 PNG)
          let imageContent: ToolContent | undefined;
          if (includeSet.has("image")) {
            try {
              const exportResult = await withRetry(() =>
                client.exportImages(parsed.fileKey, [target.id], { format: "png", scale: exportScale }),
              );
              const imgUrl = exportResult.images?.[target.id];
              if (imgUrl) {
                const bytes = await client.fetchBytes(imgUrl);
                imageContent = {
                  type: "image",
                  data: Buffer.from(bytes).toString("base64"),
                  mimeType: "image/png",
                };
              }
            } catch {
              // 封面导出失败忽略
            }
          }

          return { result: entry, imageContent };
        };

        const results = await mapConcurrent(targets, processFrame, 5);
        for (const r of results) {
          if (r.status === "fulfilled") {
            if (r.value.imageContent) content.push(r.value.imageContent);
            frameResults.push(r.value.result);
          } else {
            frameResults.push({
              frameName: "unknown",
              success: false,
              error: r.reason instanceof Error ? r.reason.message : String(r.reason),
            });
          }
        }

        // 汇总文本
        const summarySections: string[] = [];
        summarySections.push("Figma Design Analysis Results");
        summarySections.push(`File: ${parsed.fileKey}`);
        const htmlCount = frameResults.filter((r) => r.success).length;
        if (includeSet.has("html")) {
          summarySections.push(`${htmlCount}/${frameResults.length} HTML codes generated`);
        }
        summarySections.push("");

        for (const fr of frameResults) {
          summarySections.push(`\n--- ${fr.frameName} ---`);
          if (fr.success && fr.htmlCode) {
            summarySections.push("```html");
            summarySections.push(fr.htmlCode);
            summarySections.push("```");
          } else {
            summarySections.push(`Failed: ${fr.error ?? "Unknown"}`);
          }

          const mapping = fr.imageUrlMapping ?? {};
          if (Object.keys(mapping).length > 0) {
            summarySections.push(`\nImage assets (${Object.keys(mapping).length}):`);
            for (const [localPath, remoteUrl] of Object.entries(mapping)) {
              summarySections.push(`  ${localPath} <- ${remoteUrl}`);
            }
          }

          if (fr.layoutSummary) {
            summarySections.push("\n--- Layout Summary ---");
            summarySections.push(fr.layoutSummary);
          }
          if (fr.layerTree) {
            summarySections.push("\n--- Layer Structure ---");
            summarySections.push(fr.layerTree);
          }
          if (fr.designTokens) {
            summarySections.push("\n--- Design Tokens ---");
            summarySections.push(fr.designTokens);
          }
        }

        content.unshift({ type: "text", text: summarySections.join("\n").trim() });

        const structuredFrames = frameResults.map((fr) => ({
          name: fr.frameName,
          success: fr.success,
          html_code: fr.htmlCode ?? null,
          image_url_mapping: fr.imageUrlMapping ?? null,
          layout_summary: fr.layoutSummary ?? null,
          layer_tree: fr.layerTree ?? null,
          design_tokens: fr.designTokens ?? null,
          slices_count: fr.slicesCount ?? 0,
        }));

        return {
          content,
          structuredContent: {
            status: "success",
            file_key: parsed.fileKey,
            output_dir: outputDir,
            total_frames: frameResults.length,
            frames: structuredFrames,
          } as unknown as JsonObject,
        };
      } catch (error) {
        return createToolResult(
          `Failed: ${error instanceof Error ? error.message : String(error)}`,
          { status: "error", url },
          true,
        );
      }
    },
  );
}
