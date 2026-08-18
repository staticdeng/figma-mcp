#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import path from "node:path";
import { pathToFileURL } from "node:url";
import * as z from "zod/v4";

import { config } from "./config.js";
import { FigmaClient } from "./figma/client.js";
import { listFrames } from "./figma/files.js";
import { registerAllTools } from "./tools/index.js";

export function createServer(): McpServer {
  const server = new McpServer({
    name: config.serverName,
    version: config.serverVersion,
  });

  registerAllTools(server);

  // === Resources ===
  server.resource(
    "file-frames",
    new ResourceTemplate("figma://file/{key}/frames", { list: undefined }),
    { description: "List all top-level frames in a Figma file" },
    async (_uri, { key }) => {
      const client = new FigmaClient({ token: config.figmaToken });
      const result = await listFrames(client, String(key));
      return {
        contents: [
          {
            uri: _uri.href,
            mimeType: "application/json",
            text: JSON.stringify(
              {
                fileName: result.fileName,
                totalFrames: result.totalFrames,
                frames: result.frames.map((f) => ({
                  index: f.index,
                  id: f.id,
                  name: f.name,
                  width: f.width,
                  height: f.height,
                })),
              },
              null,
              2,
            ),
          },
        ],
      };
    },
  );

  // === Prompts ===
  server.prompt(
    "frontend-dev",
    "Analyze a Figma design and generate pixel-accurate frontend code",
    { url: z.string(), frame: z.string().optional() },
    ({ url, frame }) => ({
      messages: [
        {
          role: "user" as const,
          content: {
            type: "text" as const,
            text: `Analyze the Figma design at ${url}${frame ? ` (frame: "${frame}")` : ""} and generate pixel-accurate frontend code.\n\nRequirements:\n1. Use exact fonts, sizes, colors, and spacing from the design\n2. Slices/icons are already downloaded to figma-assets/slices/ - reference them via local paths\n3. Match the layout precisely (Auto Layout -> flex, otherwise absolute positioning)`,
          },
        },
      ],
    }),
  );

  server.prompt(
    "design-review",
    "Review a Figma design for consistency and implementation feasibility",
    { url: z.string() },
    ({ url }) => ({
      messages: [
        {
          role: "user" as const,
          content: {
            type: "text" as const,
            text: `Review the Figma design at ${url} for consistency:\n1. Check font usage consistency (families, sizes, weights)\n2. Verify color palette is within a design system\n3. Check spacing and border-radius patterns\n4. Flag potential implementation issues`,
          },
        },
      ],
    }),
  );

  return server;
}

export async function main(): Promise<void> {
  const server = createServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

export function isDirectExecution(
  entrypoint = process.argv[1],
  moduleUrl = import.meta.url,
): boolean {
  if (entrypoint == null) {
    return false;
  }

  try {
    return moduleUrl === pathToFileURL(realpathSync(path.resolve(entrypoint))).href;
  } catch {
    return false;
  }
}

if (isDirectExecution()) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : "Unknown error";
    console.error(`Figma MCP server failed to start: ${message}`);
    process.exitCode = 1;
  });
}
