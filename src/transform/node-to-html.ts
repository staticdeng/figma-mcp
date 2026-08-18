import { escapeHtml, minifyHtml } from "../shared/html.js";
import type { FigmaNode, UnknownRecord } from "../shared/types.js";

// ============================================================
// 基础工具
// ============================================================
export function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function num(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

export function round(value: number): number {
  return Math.round(value * 10) / 10;
}

export function getAbsBox(node: FigmaNode): { x: number; y: number; width: number; height: number } {
  const raw = node.absoluteBoundingBox;
  const box: UnknownRecord = isRecord(raw) ? raw : {};
  return {
    x: num(box.x),
    y: num(box.y),
    width: num(box.width),
    height: num(box.height),
  };
}

// ============================================================
// 颜色 / 填充 / 描边 / 效果 / 圆角
// ============================================================
export function colorToCss(color: unknown, opacity?: number): string | null {
  if (!isRecord(color)) return null;
  const r = Math.round(num(color.r) * 255);
  const g = Math.round(num(color.g) * 255);
  const b = Math.round(num(color.b) * 255);
  const a = opacity !== undefined ? opacity : num(color.a);
  return a < 1 ? `rgba(${r}, ${g}, ${b}, ${round(a)})` : `rgb(${r}, ${g}, ${b})`;
}

function computeGradientAngle(handles: unknown): number {
  if (!Array.isArray(handles) || handles.length < 2) return 90;
  const p1 = isRecord(handles[0]) ? handles[0] : {};
  const p2 = isRecord(handles[1]) ? handles[1] : {};
  const dx = num(p2.x) - num(p1.x);
  const dy = num(p2.y) - num(p1.y);
  if (dx === 0 && dy === 0) return 90;
  // Figma y 向下;CSS 0deg=to top,顺时针。angle = atan2(dx, -dy)
  const angle = (Math.atan2(dx, -dy) * 180) / Math.PI;
  return Math.round((angle + 360) % 360);
}

export function gradientToCss(fill: UnknownRecord): string | null {
  const type = String(fill.type ?? "");
  const stops = Array.isArray(fill.gradientStops) ? fill.gradientStops.filter(isRecord) : [];
  if (stops.length === 0) return null;

  const stopStr = stops
    .map((s) => {
      const c = colorToCss(s.color, typeof s.opacity === "number" ? s.opacity : undefined);
      return `${c ?? "transparent"} ${Math.round(num(s.position) * 100)}%`;
    })
    .join(", ");

  if (type === "GRADIENT_RADIAL") return `radial-gradient(circle, ${stopStr})`;
  if (type === "GRADIENT_ANGULAR") return `conic-gradient(${stopStr})`;
  const angle = computeGradientAngle(fill.gradientHandlePositions);
  return `linear-gradient(${angle}deg, ${stopStr})`;
}

function fillsToCss(node: FigmaNode): { background?: string } {
  const fills = Array.isArray(node.fills) ? node.fills.filter(isRecord) : [];
  const visible = fills.filter((f) => f.visible !== false);
  if (visible.length === 0) return {};

  // 优先 SOLID,其次渐变,最后 IMAGE(IMAGE 通常已导出为切图)
  const solid = visible.find((f) => f.type === "SOLID");
  if (solid) {
    const c = colorToCss(solid.color, typeof solid.opacity === "number" ? solid.opacity : undefined);
    if (c) return { background: c };
  }

  const gradient = visible.find((f) =>
    ["GRADIENT_LINEAR", "GRADIENT_RADIAL", "GRADIENT_ANGULAR", "GRADIENT_DIAMOND"].includes(String(f.type)),
  );
  if (gradient) {
    const g = gradientToCss(gradient);
    if (g) return { background: g };
  }

  return {};
}

function strokeToCss(node: FigmaNode): { border?: string } {
  const strokes = Array.isArray(node.strokes) ? node.strokes.filter(isRecord) : [];
  const solid = strokes.find((s) => s.type === "SOLID" && s.visible !== false);
  if (!solid) return {};
  const c = colorToCss(solid.color, typeof solid.opacity === "number" ? solid.opacity : undefined);
  if (!c) return {};
  const weight = num(node.strokeWeight) || 1;
  return { border: `${weight}px solid ${c}` };
}

function effectsToCss(node: FigmaNode): { "box-shadow"?: string; filter?: string; "backdrop-filter"?: string } {
  const effects = Array.isArray(node.effects) ? node.effects.filter(isRecord) : [];
  const visible = effects.filter((e) => e.visible !== false);
  const shadows: string[] = [];
  let layerBlur: string | undefined;
  let bgBlur: string | undefined;

  for (const e of visible) {
    const t = String(e.type ?? "");
    if (t === "DROP_SHADOW" || t === "INNER_SHADOW") {
      const c = colorToCss(e.color, typeof e.opacity === "number" ? e.opacity : undefined);
      const inset = t === "INNER_SHADOW" ? "inset " : "";
      const offset = isRecord(e.offset) ? e.offset : {};
      shadows.push(`${inset}${num(offset.x)}px ${num(offset.y)}px ${num(e.radius)}px ${c ?? "transparent"}`);
    } else if (t === "LAYER_BLUR") {
      layerBlur = `blur(${num(e.radius)}px)`;
    } else if (t === "BACKGROUND_BLUR") {
      bgBlur = `blur(${num(e.radius)}px)`;
    }
  }

  return {
    "box-shadow": shadows.length > 0 ? shadows.join(", ") : undefined,
    filter: layerBlur,
    "backdrop-filter": bgBlur,
  };
}

function radiusToCss(node: FigmaNode): string | undefined {
  if (typeof node.cornerRadius === "number" && node.cornerRadius > 0) {
    return `${node.cornerRadius}px`;
  }
  if (Array.isArray(node.rectangleCornerRadii) && node.rectangleCornerRadii.length === 4) {
    return node.rectangleCornerRadii.map((v: unknown) => `${num(v)}px`).join(" ");
  }
  return undefined;
}

// ============================================================
// Auto Layout 映射
// ============================================================
type LayoutMode = "HORIZONTAL" | "VERTICAL" | "NONE";

export function getLayoutMode(node: FigmaNode): LayoutMode {
  const m = String(node.layoutMode ?? "NONE");
  return m === "HORIZONTAL" || m === "VERTICAL" ? m : "NONE";
}

function mapPrimaryAlign(value: unknown): string {
  switch (String(value)) {
    case "CENTER":
      return "center";
    case "MAX":
      return "flex-end";
    case "SPACE_BETWEEN":
      return "space-between";
    default:
      return "flex-start";
  }
}

function mapCounterAlign(value: unknown): string {
  switch (String(value)) {
    case "CENTER":
      return "center";
    case "MAX":
      return "flex-end";
    case "MIN":
      return "flex-start";
    default:
      return "flex-start";
  }
}

// ============================================================
// 节点类型判定
// ============================================================
const CONTAINER_TYPES = new Set([
  "FRAME",
  "COMPONENT",
  "COMPONENT_SET",
  "SECTION",
  "GROUP",
  "INSTANCE",
]);

function isContainerType(type: string): boolean {
  return CONTAINER_TYPES.has(type);
}

// ============================================================
// 文本样式
// ============================================================
function textStylesToCss(node: FigmaNode): Record<string, string> {
  const style = isRecord(node.style) ? node.style : {};
  const css: Record<string, string> = {};

  // 文字颜色在 node.fills
  const fills = Array.isArray(node.fills) ? node.fills.filter(isRecord) : [];
  const solidFill = fills.find((f) => f.type === "SOLID" && f.visible !== false);
  if (solidFill) {
    const c = colorToCss(solidFill.color, typeof solidFill.opacity === "number" ? solidFill.opacity : undefined);
    if (c) css.color = c;
  }

  const fontSize = num(style.fontSize);
  if (fontSize) css["font-size"] = `${fontSize}px`;

  const family = String(style.fontFamily ?? "");
  if (family) {
    const fallbacks = ["PingFang SC", "Microsoft YaHei", "Hiragino Sans GB"];
    const parts = [family, ...fallbacks.filter((f) => f !== family), "sans-serif"];
    css["font-family"] = parts.map((f) => (f === "sans-serif" ? f : `"${f}"`)).join(", ");
  }

  const weight = num(style.fontWeight);
  if (weight) css["font-weight"] = String(Math.round(weight));

  if (typeof style.lineHeightPx === "number" && style.lineHeightPx > 0) {
    css["line-height"] = `${style.lineHeightPx}px`;
  } else if (typeof style.lineHeightPercentFontSize === "number" && style.lineHeightPercentFontSize > 0) {
    css["line-height"] = `${round(style.lineHeightPercentFontSize / 100)}`;
  }

  if (typeof style.letterSpacing === "number" && style.letterSpacing !== 0) {
    css["letter-spacing"] = `${round(style.letterSpacing)}px`;
  }

  const align = String(style.textAlignHorizontal ?? "LEFT");
  const alignMap: Record<string, string> = {
    LEFT: "left",
    CENTER: "center",
    RIGHT: "right",
    JUSTIFIED: "justify",
  };
  css["text-align"] = alignMap[align] ?? "left";

  const deco = String(style.textDecoration ?? "NONE");
  if (deco === "UNDERLINE") css["text-decoration"] = "underline";
  else if (deco === "STRIKETHROUGH") css["text-decoration"] = "line-through";

  const tcase = String(style.textCase ?? "ORIGINAL");
  if (tcase === "UPPER") css["text-transform"] = "uppercase";
  else if (tcase === "LOWER") css["text-transform"] = "lowercase";
  else if (tcase === "TITLE") css["text-transform"] = "capitalize";

  css["white-space"] = "pre-wrap";
  return css;
}

// ============================================================
// 还原主逻辑
// ============================================================
export interface NodeAssetInfo {
  localPath: string;
  exportUrl: string;
}

export interface NodeToHtmlOptions {
  /** nodeId -> 已导出下载的切图信息 */
  nodeAssets: Map<string, NodeAssetInfo>;
}

export interface NodeToHtmlResult {
  html: string;
  imageUrlMapping: Record<string, string>;
}

function styleToCssString(styles: Record<string, string | undefined>): string {
  return Object.entries(styles)
    .filter(([, v]) => v !== undefined && v !== "")
    .map(([k, v]) => `${k}: ${v}`)
    .join("; ");
}

export function convertNodeToHtml(root: FigmaNode, options: NodeToHtmlOptions): NodeToHtmlResult {
  const cssRules: string[] = [];
  const imageUrlMapping: Record<string, string> = {};
  let counter = 0;

  const nextClass = (): string => `el${++counter}`;

  const generate = (node: FigmaNode, parentBox: { x: number; y: number }, parentIsAuto: boolean): string => {
    if (!isRecord(node) || node.visible === false) return "";
    const id = String(node.id ?? "");
    const name = String(node.name ?? "");
    const type = String(node.type ?? "");
    const box = getAbsBox(node);

    const styles: Record<string, string | undefined> = {};

    // 定位
    if (!parentIsAuto) {
      styles["position"] = "absolute";
      styles["left"] = `${round(box.x - parentBox.x)}px`;
      styles["top"] = `${round(box.y - parentBox.y)}px`;
    }
    styles["width"] = `${round(box.width)}px`;
    styles["height"] = `${round(box.height)}px`;

    // opacity
    if (typeof node.opacity === "number" && node.opacity < 1) {
      styles["opacity"] = String(round(node.opacity));
    }

    // 圆角
    const radius = radiusToCss(node);
    if (radius) styles["border-radius"] = radius;
    if (type === "ELLIPSE") styles["border-radius"] = "50%";

    // 描边 / 阴影 / 模糊
    const stroke = strokeToCss(node);
    if (stroke.border) styles["border"] = stroke.border;
    const fx = effectsToCss(node);
    if (fx["box-shadow"]) styles["box-shadow"] = fx["box-shadow"];
    if (fx.filter) styles["filter"] = fx.filter;
    if (fx["backdrop-filter"]) styles["backdrop-filter"] = fx["backdrop-filter"];

    // 已导出为切图 -> <img>
    const asset = options.nodeAssets.get(id);
    if (asset) {
      imageUrlMapping[asset.localPath] = asset.exportUrl;
      styles["display"] = "block";
      const cls = nextClass();
      cssRules.push(`.${cls}{${styleToCssString(styles)}}`);
      return `<img class="${cls}" src="${escapeHtml(asset.localPath)}" alt="${escapeHtml(name)}" />`;
    }

    const isContainer = isContainerType(type);
    const layoutMode = getLayoutMode(node);
    const isAuto = layoutMode !== "NONE";

    // TEXT
    if (type === "TEXT") {
      Object.assign(styles, textStylesToCss(node));
      const cls = nextClass();
      cssRules.push(`.${cls}{${styleToCssString(styles)}}`);
      const text = String(node.characters ?? "");
      return `<div class="${cls}">${escapeHtml(text)}</div>`;
    }

    // 容器布局
    if (isContainer) {
      if (isAuto) {
        styles["display"] = "flex";
        styles["flex-direction"] = layoutMode === "HORIZONTAL" ? "row" : "column";
        const itemSpacing = num(node.itemSpacing);
        if (itemSpacing) styles["gap"] = `${itemSpacing}px`;
        const pl = num(node.paddingLeft);
        const pr = num(node.paddingRight);
        const pt = num(node.paddingTop);
        const pb = num(node.paddingBottom);
        if (pl || pr || pt || pb) {
          styles["padding"] = `${pt}px ${pr}px ${pb}px ${pl}px`;
        }
        styles["justify-content"] = mapPrimaryAlign(node.primaryAxisAlignItems);
        styles["align-items"] = mapCounterAlign(node.counterAxisAlignItems);
        if (node.layoutWrap === "WRAP") styles["flex-wrap"] = "wrap";
      } else {
        // 非 Auto Layout 容器:作为子节点 absolute 定位的参照
        if (parentIsAuto) {
          styles["position"] = "relative";
        }
        if (node.clipsContent !== false && type !== "GROUP") {
          styles["overflow"] = "hidden";
        }
      }

      // 容器自身填充
      const bg = fillsToCss(node);
      if (bg.background) styles["background"] = bg.background;

      const cls = nextClass();
      cssRules.push(`.${cls}{${styleToCssString(styles)}}`);

      const children = Array.isArray(node.children) ? node.children : [];
      const childParentBox = { x: box.x, y: box.y };
      const childHtml = children
        .map((child) => generate(child, childParentBox, isAuto))
        .filter(Boolean)
        .join("\n");
      return `<div class="${cls}">\n${childHtml}\n</div>`;
    }

    // 形状(RECTANGLE / ELLIPSE 等,未导出)
    const bg = fillsToCss(node);
    if (bg.background) styles["background"] = bg.background;
    const cls = nextClass();
    cssRules.push(`.${cls}{${styleToCssString(styles)}}`);
    return `<div class="${cls}"></div>`;
  };

  // 根节点 -> .design 容器
  const rootBox = getAbsBox(root);
  const rootStyles: Record<string, string | undefined> = {
    position: "relative",
    width: `${round(rootBox.width)}px`,
    height: `${round(rootBox.height)}px`,
    margin: "0 auto",
  };
  if (root.clipsContent !== false) rootStyles["overflow"] = "hidden";

  const rootLayoutMode = getLayoutMode(root);
  const rootIsAuto = rootLayoutMode !== "NONE";
  if (rootIsAuto) {
    rootStyles["display"] = "flex";
    rootStyles["flex-direction"] = rootLayoutMode === "HORIZONTAL" ? "row" : "column";
    const itemSpacing = num(root.itemSpacing);
    if (itemSpacing) rootStyles["gap"] = `${itemSpacing}px`;
    rootStyles["justify-content"] = mapPrimaryAlign(root.primaryAxisAlignItems);
    rootStyles["align-items"] = mapCounterAlign(root.counterAxisAlignItems);
  }
  const rootBg = fillsToCss(root);
  if (rootBg.background) rootStyles["background"] = rootBg.background;
  const rootRadius = radiusToCss(root);
  if (rootRadius) rootStyles["border-radius"] = rootRadius;

  cssRules.unshift(`.design{${styleToCssString(rootStyles)}}`);

  const children = Array.isArray(root.children) ? root.children : [];
  const inner = children
    .map((child) => generate(child, { x: rootBox.x, y: rootBox.y }, rootIsAuto))
    .filter(Boolean)
    .join("\n");

  const html =
    `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">` +
    `<meta name="viewport" content="width=device-width, initial-scale=1.0">` +
    `<title>${escapeHtml(String(root.name ?? "Design"))}</title><style>` +
    `*{margin:0;padding:0;box-sizing:border-box}img{display:block}` +
    cssRules.join("\n") +
    `</style></head><body>\n<div class="design">\n${inner}\n</div>\n</body></html>`;

  return { html: minifyHtml(html), imageUrlMapping };
}
