import path from "node:path";

import { ConfigurationError } from "./shared/errors.js";
import type { AppConfig } from "./shared/types.js";

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_OUTPUT_DIR = "figma-assets";
const DEFAULT_EXPORT_SCALE = 2;

function readPositiveInteger(rawValue: string | undefined, fallback: number, key: string): number {
  if (rawValue == null || rawValue.trim() === "") {
    return fallback;
  }

  const parsed = Number.parseInt(rawValue, 10);

  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new ConfigurationError(`${key} must be a positive integer.`, {
      key,
      rawValue,
    });
  }

  return parsed;
}

function readLogLevel(rawValue: string | undefined): AppConfig["logLevel"] {
  switch (rawValue) {
    case undefined:
    case "":
      return "info";
    case "info":
    case "debug":
    case "warn":
    case "error":
      return rawValue;
    default:
      throw new ConfigurationError("LOG_LEVEL must be one of debug/info/warn/error.", {
        key: "LOG_LEVEL",
        rawValue,
      });
  }
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  return {
    serverName: env.MCP_SERVER_NAME ?? "figma-mcp",
    serverVersion: env.MCP_SERVER_VERSION ?? "0.1.0",
    figmaBaseUrl: env.FIGMA_BASE_URL ?? "https://api.figma.com",
    outputDir: path.resolve(process.cwd(), env.FIGMA_OUTPUT_DIR ?? DEFAULT_OUTPUT_DIR),
    requestTimeoutMs: readPositiveInteger(
      env.FIGMA_REQUEST_TIMEOUT_MS,
      DEFAULT_TIMEOUT_MS,
      "FIGMA_REQUEST_TIMEOUT_MS",
    ),
    exportScale: readPositiveInteger(env.FIGMA_EXPORT_SCALE, DEFAULT_EXPORT_SCALE, "FIGMA_EXPORT_SCALE"),
    logLevel: readLogLevel(env.LOG_LEVEL),
    figmaToken: env.FIGMA_TOKEN,
  };
}

export const config = loadConfig();
