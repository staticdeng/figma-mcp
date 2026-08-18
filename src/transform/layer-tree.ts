import type { FigmaNode } from "../shared/types.js";
import { getAbsBox, isRecord } from "./node-to-html.js";

export function extractLayerTree(root: FigmaNode, maxDepth = 4): string {
  const lines: string[] = [];
  const rootBox = getAbsBox(root);
  lines.push(
    `Frame: ${String(root.name ?? "?")} (${Math.round(rootBox.width)}x${Math.round(rootBox.height)})`,
  );

  const children = Array.isArray(root.children) ? root.children : [];
  lines.push(`Total layers: ${children.length}`);
  lines.push("");

  const walk = (node: FigmaNode, depth: number): void => {
    if (depth > maxDepth || !isRecord(node) || node.visible === false) return;
    const box = getAbsBox(node);
    const type = String(node.type ?? "?");
    const name = String(node.name ?? "?");
    let line = `${"  ".repeat(depth)}${type}: ${name} (${Math.round(box.width)}x${Math.round(box.height)})`;
    if (type === "TEXT") {
      const chars = String(node.characters ?? "").slice(0, 40);
      if (chars) line += ` "${chars}"`;
    }
    lines.push(line);
    const kids = Array.isArray(node.children) ? node.children : [];
    for (const child of kids) walk(child, depth + 1);
  };

  for (const child of children) walk(child, 1);
  return lines.join("\n");
}
