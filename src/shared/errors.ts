import type { JsonObject, ToolExecutionResult } from "./types.js";

export class AppError extends Error {
  public readonly code: string;
  public readonly details?: JsonObject;

  public constructor(code: string, message: string, details?: JsonObject, options?: ErrorOptions) {
    super(message, options);
    this.name = this.constructor.name;
    this.code = code;
    this.details = details;
  }
}

export class ConfigurationError extends AppError {
  public constructor(message: string, details?: JsonObject, options?: ErrorOptions) {
    super("CONFIGURATION_ERROR", message, details, options);
  }
}

export class FigmaApiError extends AppError {
  public readonly statusCode?: number;
  public readonly requestUrl?: string;

  public constructor(
    message: string,
    options: { statusCode?: number; requestUrl?: string; details?: JsonObject } = {},
  ) {
    super("FIGMA_API_ERROR", message, options.details);
    this.name = "FigmaApiError";
    this.statusCode = options.statusCode;
    this.requestUrl = options.requestUrl;
  }
}

export function toErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }

  return "Unknown error";
}

export function createToolResult(
  text: string,
  structuredContent?: JsonObject,
  isError = false,
): ToolExecutionResult {
  return {
    content: [
      {
        type: "text",
        text,
      },
    ],
    ...(structuredContent ? { structuredContent } : {}),
    ...(isError ? { isError: true } : {}),
  };
}
