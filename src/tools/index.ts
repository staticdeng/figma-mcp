import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import { registerDesignTool } from "./design.js";

export { registerDesignTool };

const toolRegistrations = [registerDesignTool] as const;

export function registerAllTools(server: McpServer): void {
  for (const registerTool of toolRegistrations) {
    registerTool(server);
  }
}
