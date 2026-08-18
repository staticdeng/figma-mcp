import type { FigmaNode } from "../shared/types.js";
import { colorToCss, gradientToCss, isRecord, num } from "./node-to-html.js";

export function extractDesignTokens(root: FigmaNode): string {
  const colors = new Map<string, number>();
  const fonts = new Map<string, number>();
  const gradients = new Map<string, number>();
  const shadows = new Map<string, number>();
  const radii = new Map<string, number>();
  const borders = new Map<string, number>();

  const addTo = (map: Map<string, number>, key: string | null | undefined): void => {
    if (!key) return;
    map.set(key, (map.get(key) ?? 0) + 1);
  };

  const walk = (node: FigmaNode): void => {
    if (!isRecord(node) || node.visible === false) return;

    const fills = Array.isArray(node.fills) ? node.fills.filter(isRecord) : [];
    for (const fill of fills) {
      if (fill.visible === false) continue;
      const t = String(fill.type ?? "");
      if (t === "SOLID") {
        addTo(colors, colorToCss(fill.color, typeof fill.opacity === "number" ? fill.opacity : undefined));
      } else if (t.startsWith("GRADIENT")) {
        addTo(gradients, gradientToCss(fill));
      }
    }

    const strokes = Array.isArray(node.strokes) ? node.strokes.filter(isRecord) : [];
    for (const s of strokes) {
      if (s.visible === false || s.type !== "SOLID") continue;
      const c = colorToCss(s.color, typeof s.opacity === "number" ? s.opacity : undefined);
      const w = num(node.strokeWeight) || 1;
      addTo(borders, c ? `${w}px solid ${c}` : null);
    }

    const effects = Array.isArray(node.effects) ? node.effects.filter(isRecord) : [];
    for (const e of effects) {
      if (e.visible === false) continue;
      const t = String(e.type ?? "");
      if (t === "DROP_SHADOW" || t === "INNER_SHADOW") {
        const c = colorToCss(e.color, typeof e.opacity === "number" ? e.opacity : undefined);
        const offset = isRecord(e.offset) ? e.offset : {};
        const inset = t === "INNER_SHADOW" ? "inset " : "";
        addTo(shadows, `${inset}${num(offset.x)}px ${num(offset.y)}px ${num(e.radius)}px ${c ?? "transparent"}`);
      }
    }

    if (typeof node.cornerRadius === "number" && node.cornerRadius > 0) {
      addTo(radii, `${node.cornerRadius}px`);
    } else if (Array.isArray(node.rectangleCornerRadii) && node.rectangleCornerRadii.length === 4) {
      const vals = node.rectangleCornerRadii.map((v: unknown) => num(v));
      const unique = [...new Set(vals)];
      if (unique.length === 1) {
        if (unique[0] > 0) addTo(radii, `${unique[0]}px`);
      } else {
        addTo(radii, vals.map((v) => `${v}px`).join(" "));
      }
    }

    if (String(node.type) === "TEXT") {
      const style = isRecord(node.style) ? node.style : {};
      const family = String(style.fontFamily ?? "");
      const size = num(style.fontSize);
      const weight = num(style.fontWeight);
      if (family || size) {
        const parts = [
          family,
          weight ? String(Math.round(weight)) : "",
          size ? `${size}px` : "",
        ].filter(Boolean);
        addTo(fonts, parts.join(" / "));
      }
    }

    const children = Array.isArray(node.children) ? node.children : [];
    for (const child of children) walk(child);
  };

  walk(root);

  const sorted = (map: Map<string, number>): [string, number][] =>
    [...map.entries()].sort((a, b) => b[1] - a[1]);

  const section = (title: string, map: Map<string, number>): string => {
    if (map.size === 0) return "";
    const lines = [`${title} (${map.size} unique):`];
    for (const [key, count] of sorted(map)) {
      lines.push(`  ${key} x${count}`);
    }
    return lines.join("\n");
  };

  const sections = [
    section("Colors", colors),
    section("Fonts", fonts),
    section("Gradients", gradients),
    section("Shadows", shadows),
    section("Borders", borders),
    section("Border Radius", radii),
  ].filter(Boolean);

  if (sections.length === 0) return "";
  return `=== Design Tokens ===\n\n${sections.join("\n\n")}`;
}
