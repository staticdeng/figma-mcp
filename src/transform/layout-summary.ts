import type { FigmaNode } from "../shared/types.js";
import { getAbsBox, getLayoutMode, isRecord } from "./node-to-html.js";

export function extractLayoutSummary(root: FigmaNode): string {
  const lines: string[] = [];
  const rootBox = getAbsBox(root);
  lines.push(`Canvas: ${Math.round(rootBox.width)}x${Math.round(rootBox.height)}`);
  lines.push(`Root layout: ${getLayoutMode(root)}`);

  const children = Array.isArray(root.children) ? root.children : [];
  lines.push(`Top-level nodes: ${children.length}`);
  lines.push("");

  for (const child of children) {
    if (!isRecord(child) || child.visible === false) continue;
    const box = getAbsBox(child);
    const type = String(child.type ?? "?");
    const name = String(child.name ?? "?");
    const mode = getLayoutMode(child);
    const kids = Array.isArray(child.children) ? child.children : [];
    const position = `(${Math.round(box.x - rootBox.x)},${Math.round(box.y - rootBox.y)})`;
    const layoutTag = mode !== "NONE" ? ` [${mode}]` : "";
    const childTag = kids.length ? ` (${kids.length} children)` : "";
    lines.push(
      `- [${type}] ${name}: ${Math.round(box.width)}x${Math.round(box.height)} at ${position}${layoutTag}${childTag}`,
    );
  }

  return lines.join("\n");
}
