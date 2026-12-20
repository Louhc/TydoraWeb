// 卡片分页：
// 1. 存在 --- 分割线（hr）时：严格按每个 hr 底部切分，分割线之间各自成一张卡片
//    （高度由 render.ts 按分段内容自适应），断点吸附至下一块顶边避免切穿首行；
// 2. 不存在任何 hr 时：智能语义分页（按页高 + 语义块边界 + 防孤立标题 + 尾页均衡）：
//    - 优先在章节标题（H1–H3，卡片已达 58%+ 满度）处提前换卡，使每张卡片主题完整；
//    - 保护完整语义块（段落、列表项、代码块、引用、Callout、公式块、短表格、图片、图表），
//      仅在单块超过整页高度时按内部行（表格 tr / 文本视觉行）安全切分；
//    - 禁止标题孤立在卡片底部（防孤立标题守卫，连续标题一并随下文移到下一卡）；
//    - 尾页内容过少（< 22% 页高）时，尝试从上一卡末尾平顺回拉 1–2 个块以均衡版面。
// 所有断点均为内容相对坐标（CSS px）。

/** 不可分割块级元素选择器（同时用于空段检测与块级锚点对齐） */
export const UNSPLITTABLE_SELECTORS = [
  "p",
  "li",
  "pre",
  "blockquote",
  "h1", "h2", "h3", "h4", "h5", "h6",
  ".callout",
  "table",
  "tr",
  "figure",
  "img",
  "svg",
  ".tiptap-mathematics-render",
  ".tydora-math-block",
  "ul[data-type='taskList'] > li",
];

const HEADING_TAGS = new Set(["H1", "H2", "H3", "H4", "H5", "H6"]);
const MAJOR_HEADING_TAGS = new Set(["H1", "H2", "H3"]);

interface LineRect {
  top: number;
  bottom: number;
}

interface BlockRect {
  el: HTMLElement;
  tag: string;
  top: number;
  bottom: number;
  height: number;
  isHeading: boolean;
  isMajorHeading: boolean;
}

export interface ComputePageBreaksOptions {
  /** 正文起始偏移（例如无分割线模式下提取首个 H1 到封面后的起始坐标） */
  startOffset?: number;
}

/** 收集元素内每个视觉行（处理自动换行）的上下边界，坐标相对内容顶部 */
function collectTextLines(el: HTMLElement, offsetTop: number): LineRect[] {
  const lines: LineRect[] = [];
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let node: Node | null;
  while ((node = walker.nextNode())) {
    if (!node.nodeValue || !node.nodeValue.trim()) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    const rects = range.getClientRects();
    for (let i = 0; i < rects.length; i++) {
      const rect = rects[i];
      if (rect.height <= 0 || rect.width <= 0) continue;
      lines.push({ top: rect.top - offsetTop, bottom: rect.bottom - offsetTop });
    }
  }
  if (lines.length === 0) return [];

  lines.sort((a, b) => a.top - b.top);
  const merged: LineRect[] = [];
  for (const line of lines) {
    const last = merged[merged.length - 1];
    if (last && Math.abs(line.top - last.top) < 2) {
      last.bottom = Math.max(last.bottom, line.bottom);
    } else {
      merged.push({ top: line.top, bottom: line.bottom });
    }
  }
  return merged;
}

/** 在不超过 limitY 的前提下，将断点吸附到最干净的视觉行间边界（绝不切穿一行文字） */
function snapToSafeLineBoundary(
  limitY: number,
  currentY: number,
  lines: LineRect[],
): number {
  let lastFittingBottom = -1;
  let nextLineTop = -1;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].bottom <= limitY + 0.5) {
      lastFittingBottom = lines[i].bottom;
      nextLineTop = i + 1 < lines.length ? lines[i + 1].top : -1;
    } else {
      break;
    }
  }
  if (nextLineTop > currentY + 4 && nextLineTop <= limitY + 12) {
    return nextLineTop;
  }
  if (lastFittingBottom > currentY + 4) {
    return lastFittingBottom;
  }
  return limitY;
}

/** 把断点向下吸附到下一行的行顶（hr 分支专用） */
function snapDownToLineStart(y: number, lines: LineRect[]): number {
  let best = Number.POSITIVE_INFINITY;
  for (const line of lines) {
    if (line.top >= y - 0.5 && line.top < best) best = line.top;
  }
  return Number.isFinite(best) ? best : y;
}

/** 把断点向上吸到下一个块的顶边（hr 分支专用，避免切进下一块首行） */
function snapUpToBlockTop(afterY: number, y: number, rects: { top: number }[]): number {
  let best = Number.POSITIVE_INFINITY;
  for (const r of rects) {
    if (r.top > afterY - 0.5 && r.top < y && r.top < best) best = r.top;
  }
  return Number.isFinite(best) ? best : y;
}

/**
 * 如果区间 [currentY, nextY] 末尾落在一个或多个连续标题上（标题后无正文内容），
 * 将断点回退到该标题组顶边，避免标题孤立在卡片底部。
 */
function pullBackOrphanHeadings(
  currentY: number,
  nextY: number,
  topLevelBlocks: BlockRect[],
): number {
  const inCard = topLevelBlocks.filter(
    (b) => b.top >= currentY - 1 && b.bottom <= nextY + 1.5,
  );
  if (inCard.length === 0) return nextY;

  let idx = inCard.length - 1;
  while (idx >= 0 && inCard[idx].isHeading) {
    idx--;
  }
  // 末尾全部是标题，或者至少回退了一个尾部孤立标题
  if (idx < inCard.length - 1) {
    const firstTrailingHeading = inCard[idx + 1];
    if (firstTrailingHeading.top > currentY + 8) {
      return firstTrailingHeading.top;
    }
  }
  return nextY;
}

/** 过滤出顶层流式块（去掉已被其他收集块包裹的嵌套子元素，用于章节/孤立标题/尾页均衡判断） */
function extractTopLevelBlocks(rects: BlockRect[]): BlockRect[] {
  const elSet = new Set(rects.map((r) => r.el));
  return rects
    .filter((r) => {
      let p = r.el.parentElement;
      while (p) {
        if (elSet.has(p)) return false;
        p = p.parentElement;
      }
      return true;
    })
    .sort((a, b) => a.top - b.top);
}

/**
 * 尾页均衡：无分割线模式下，若最后一张卡片内容极少（< 22% 页高），
 * 尝试将最后一个断点向前微调到更早的块边界，使倒数两张卡片视觉更均衡且不产生孤立标题。
 */
function rebalanceTrailingOrphan(
  breaks: number[],
  pageContentH: number,
  contentBottom: number,
  topLevelBlocks: BlockRect[],
): void {
  if (breaks.length < 3) return;
  const lastIdx = breaks.length - 2;
  const prevStart = breaks[lastIdx - 1];
  const lastBreak = breaks[lastIdx];
  const trailingH = contentBottom - lastBreak;
  if (trailingH >= pageContentH * 0.22) return;

  // 若两张卡片合计仅略超一页（<= 106%），可直接合并，避免拆出一张仅 1-2 行的尾卡
  if (contentBottom - prevStart <= pageContentH * 1.06) {
    breaks.splice(lastIdx, 1);
    return;
  }

  // 否则寻找候选块边界：使倒数第二卡 >= 52% 满，且尾卡在 [24%, 96%] 之间
  const minPrevEnd = prevStart + pageContentH * 0.52;
  const maxLastBreak = Math.min(lastBreak - 8, contentBottom - pageContentH * 0.24);
  const minLastBreak = Math.max(minPrevEnd, contentBottom - pageContentH * 0.96);
  if (minLastBreak >= maxLastBreak) return;

  const candidates = topLevelBlocks
    .map((b) => b.top)
    .filter((y) => y >= minLastBreak && y <= maxLastBreak);
  if (candidates.length === 0) return;

  // 优先选章节标题，否则选最接近两页均分点的块顶边
  const idealMid = (prevStart + contentBottom) / 2;
  let best = -1;
  let bestScore = Number.POSITIVE_INFINITY;
  for (const y of candidates) {
    const guarded = pullBackOrphanHeadings(prevStart, y, topLevelBlocks);
    if (guarded < minLastBreak || guarded > maxLastBreak) continue;
    const blockAt = topLevelBlocks.find((b) => Math.abs(b.top - guarded) < 1.5);
    const headingBonus = blockAt?.isMajorHeading ? -60 : blockAt?.isHeading ? -30 : 0;
    const score = Math.abs(guarded - idealMid) + headingBonus;
    if (score < bestScore) {
      bestScore = score;
      best = guarded;
    }
  }
  if (best > prevStart + 8 && best < contentBottom - 8) {
    breaks[lastIdx] = best;
  }
}

/**
 * 计算分页断点。返回内容相对坐标（CSS px），首尾分别为 startOffset（默认 0）与内容总高。
 * 内容中存在 hr（---）时严格按分割线分页；无 hr 时执行智能语义分页。
 */
export function computePageBreaks(
  contentEl: HTMLElement,
  pageContentH: number,
  options?: ComputePageBreaksOptions,
): number[] {
  const contentRect = contentEl.getBoundingClientRect();
  const offsetTop = contentRect.top;
  const contentBottom = contentEl.offsetHeight;

  if (contentBottom <= 0) return [0, 0];

  const elements = Array.from(contentEl.querySelectorAll(UNSPLITTABLE_SELECTORS.join(", ")));
  const rects: BlockRect[] = elements
    .map((el) => {
      const htmlEl = el as HTMLElement;
      const rect = htmlEl.getBoundingClientRect();
      const tag = htmlEl.tagName;
      return {
        el: htmlEl,
        tag,
        top: rect.top - offsetTop,
        bottom: rect.bottom - offsetTop,
        height: rect.height,
        isHeading: HEADING_TAGS.has(tag),
        isMajorHeading: MAJOR_HEADING_TAGS.has(tag),
      };
    })
    .filter((r) => r.height > 0);

  // 分割线（--- / <hr>）：作为显式分页点收集
  const hrRects = Array.from(contentEl.querySelectorAll("hr"))
    .map((el) => {
      const rect = el.getBoundingClientRect();
      return {
        el: el as HTMLElement,
        top: rect.top - offsetTop,
        bottom: rect.bottom - offsetTop,
        height: rect.height,
      };
    })
    .filter((r) => r.height > 0);

  // ── 1. 严格分割线分页 ──
  if (hrRects.length > 0) {
    const allLines = collectTextLines(contentEl, offsetTop);
    const breaks: number[] = [0];
    for (const hr of hrRects) {
      const snapped = snapDownToLineStart(hr.bottom, allLines);
      const b = snapUpToBlockTop(hr.bottom, snapped, rects);
      if (b > breaks[breaks.length - 1] && b < contentBottom) breaks.push(b);
    }
    if (breaks[breaks.length - 1] < contentBottom) breaks.push(contentBottom);
    return breaks;
  }

  // ── 2. 无分割线：智能语义分页 ──
  const startY = Math.max(0, Math.min(options?.startOffset ?? 0, contentBottom));
  if (startY >= contentBottom - 1) return [startY, contentBottom];

  const topLevelBlocks = extractTopLevelBlocks(rects);
  const codeBlockLines = new Map<HTMLElement, LineRect[]>();
  for (const r of rects) {
    if (r.tag !== "PRE") continue;
    const lines = collectTextLines(r.el, offsetTop);
    if (lines.length > 0) codeBlockLines.set(r.el, lines);
  }

  const breaks: number[] = [startY];
  let currentY = startY;

  while (currentY < contentBottom) {
    const limitY = currentY + pageContentH;
    if (limitY >= contentBottom - 1) break;

    let nextY = limitY;

    // 规则 A：若卡片已达到 58%+ 满度且范围内出现章节标题（H1–H3），优先在该标题前自然换卡
    const sectionThreshold = currentY + pageContentH * 0.58;
    const sectionHeading = [...topLevelBlocks]
      .reverse()
      .find(
        (b) =>
          b.isMajorHeading &&
          b.top >= sectionThreshold &&
          b.top < limitY - 4,
      );

    if (sectionHeading) {
      nextY = sectionHeading.top;
    } else {
      // 规则 B：检查跨过 limitY 的块，优先保持语义块完整；仅超长块按内部行切分
      const crossing = rects.filter((r) => r.top < limitY && r.bottom > limitY);
      const intactCandidate = crossing.find(
        (r) => r.height <= pageContentH * 0.95 && r.top > currentY + 8,
      );

      if (intactCandidate) {
        nextY = intactCandidate.top;
      } else if (crossing.length > 0) {
        // 所有跨界块均超过单页高（超长代码块 / 超长表格 / 超长段落 / 超长引用）
        const cutPre = crossing.find((r) => r.tag === "PRE");
        const cutTable = crossing.find((r) => r.tag === "TABLE");
        if (cutPre) {
          const lines = codeBlockLines.get(cutPre.el);
          if (lines && lines.length > 0) {
            nextY = snapToSafeLineBoundary(limitY, currentY, lines);
          }
        } else if (cutTable) {
          // 超长表格按行（tr）切分，不切穿单元格
          const cutRow = crossing.find((r) => r.tag === "TR");
          if (cutRow && cutRow.top > currentY + 8) {
            nextY = cutRow.top;
          }
        } else {
          // 超长段落 / 列表项 / 引用：取最内层块按视觉行安全切分
          const deepest = crossing[crossing.length - 1];
          const lines = collectTextLines(deepest.el, offsetTop);
          if (lines.length > 1) {
            nextY = snapToSafeLineBoundary(limitY, currentY, lines);
          }
        }
      } else {
        // limitY 落在两块之间的留白处：吸附到下一个块顶边，保证锚点对齐干净
        const nextBlock = topLevelBlocks.find((b) => b.top >= limitY - 1 && b.top < contentBottom);
        if (nextBlock && nextBlock.top > currentY + 8 && nextBlock.top <= limitY + 24) {
          nextY = nextBlock.top;
        }
      }
    }

    // 规则 C：防孤立标题守卫——不让任何标题独自留在当前卡片底部
    nextY = pullBackOrphanHeadings(currentY, nextY, topLevelBlocks);

    if (nextY <= currentY + 4) {
      nextY = Math.min(limitY, contentBottom);
    }
    breaks.push(nextY);
    currentY = nextY;
  }

  breaks.push(contentBottom);

  // 规则 E：尾页孤儿均衡
  rebalanceTrailingOrphan(breaks, pageContentH, contentBottom, topLevelBlocks);

  return breaks;
}
