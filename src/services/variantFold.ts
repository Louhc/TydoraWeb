/**
 * 字形等价折叠（边栏模糊搜索 T1）。语义与不变式见 docs/fuzzy-search-plan.md §4/§5.1。
 *
 * - 逐**码点** 1:1 折叠：`foldText(s).length === s.length`（UTF-16 长度亦不变，因每码点
 *   映射到单码点且代理对整体处理）⇒ 折叠串命中下标 == 原串下标 ⇒ 高亮可回切原文。
 * - 不做 NFKC（合字/组合序列会破坏 1:1）；此类字符视为不匹配（已知限制）。
 * - 表**静态导入**（方案 v1.2 偏差：原设计懒加载 dynamic import；实测 dev/HMR 下
 *   模块实例分裂致插件路径拿到未加载表的实例 → 折叠失效。表仅 ~30KB 源，入主 bundle
 *   代价可接受，换单实例保证）。
 */

import { VARIANT_FOLD_PAIRS } from "./variantFoldData";

const foldMap: Map<string, string> = (() => {
  const map = new Map<string, string>();
  const cps = [...VARIANT_FOLD_PAIRS];
  for (let i = 0; i < cps.length; i += 2) map.set(cps[i], cps[i + 1]);
  return map;
})();

/** 查询是否需要字形折叠（汉字或全角形） */
export function needsFold(s: string): boolean {
  return /[\p{Script=Han}　-ヿ＀-￯]/u.test(s);
}

/** 表未加载时的兜底：ASCII 大小写 + 全角→半角（1:1） */
function fallbackFold(ch: string): string {
  const cp = ch.codePointAt(0)!;
  if (cp >= 0x41 && cp <= 0x5a) return String.fromCodePoint(cp + 0x20);
  if (cp >= 0xff01 && cp <= 0xff5e) return String.fromCodePoint(cp - 0xfee0);
  if (cp === 0x3000) return " ";
  return ch;
}

/** 兼容旧调用：表已静态就绪，恒即决议 */
export function ensureVariantFold(): Promise<void> {
  return Promise.resolve();
}

/** 单码点折叠（表优先，兜底大小写/宽度） */
export function foldChar(ch: string): string {
  const hit = foldMap.get(ch);
  if (hit !== undefined) return hit;
  return fallbackFold(ch);
}

/**
 * 逐码点 1:1 折叠。表含字形/宽度等价（代表 = 类内最小码位）；大小写运行时统一
 * lowercase（展开型如 İ → i̇ 两码点者落回原字符，保 1:1）。
 */
export function foldText(s: string): string {
  let out = "";
  for (const ch of s) {
    let f = foldChar(ch);
    const lower = f.toLowerCase();
    if ([...lower].length === 1) f = lower;
    out += f;
  }
  return out;
}

/** 折叠查询（短串缓存） */
const queryCache = new Map<string, string>();
export function foldQuery(q: string): string {
  const hit = queryCache.get(q);
  if (hit !== undefined) return hit;
  const f = foldText(q);
  if (queryCache.size > 256) queryCache.clear();
  queryCache.set(q, f);
  return f;
}
