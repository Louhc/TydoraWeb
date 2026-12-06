/**
 * 在替换文本（WikiLink / Ruby / 模板 / 标签）时，跳过被反引号包裹的内联代码段，
 * 避免 `` `[[...]]` ``、`` `{{Ruby|...}}` ``、`` `#tag` `` 等代码内容被错误解析为 HTML。
 *
 * 按 CommonMark 规范匹配成对反引号（开闭反引号连续长度须严格相等，且跳过 `\` 转义反引号）。
 */

function isEscaped(text: string, idx: number): boolean {
  let bs = 0;
  for (let p = idx - 1; p >= 0 && text[p] === "\\"; p--) bs++;
  return bs % 2 === 1;
}

/** 从 `start` 处（`text[start] === '`'`）查找同长度闭合反引号起点；未闭合返回 -1 */
export function findClosingBackticks(text: string, start: number, tickLen: number): number {
  const n = text.length;
  let j = start + tickLen;
  while (j < n) {
    if (text[j] === "`") {
      let k = 0;
      while (j + k < n && text[j + k] === "`") k++;
      if (k === tickLen) return j;
      j += k;
    } else {
      j++;
    }
  }
  return -1;
}

export function applyOutsideCodeSpans(
  content: string,
  apply: (text: string) => string,
): string {
  if (!content.includes("`")) return apply(content);
  let result = "";
  let buffer = "";
  let i = 0;
  const n = content.length;

  const flush = () => {
    if (buffer) {
      result += apply(buffer);
      buffer = "";
    }
  };

  while (i < n) {
    if (content[i] === "`" && !isEscaped(content, i)) {
      let tickLen = 0;
      while (i + tickLen < n && content[i + tickLen] === "`") tickLen++;

      const closeIdx = findClosingBackticks(content, i, tickLen);
      if (closeIdx === -1) {
        // 未闭合的反引号按普通文本原样保留，整段跳过以免拆散连续反引号
        buffer += content.slice(i, i + tickLen);
        i += tickLen;
        continue;
      }

      flush();
      result += content.slice(i, closeIdx + tickLen);
      i = closeIdx + tickLen;
    } else {
      buffer += content[i];
      i++;
    }
  }

  flush();
  return result;
}

/**
 * 判断一段前缀文本中是否存在尚未闭合的开反引号（如正在输入 `` `{{Ruby|文字|Ruby}} ``）。
 * 用于在用户敲出闭合反引号之前暂缓 Ruby / 模板的即时转换。
 */
export function hasUnclosedBacktick(prefix: string): boolean {
  if (!prefix.includes("`")) return false;
  const n = prefix.length;
  let i = 0;
  while (i < n) {
    if (prefix[i] === "`" && !isEscaped(prefix, i)) {
      let tickLen = 0;
      while (i + tickLen < n && prefix[i + tickLen] === "`") tickLen++;
      const closeIdx = findClosingBackticks(prefix, i, tickLen);
      if (closeIdx === -1) return true;
      i = closeIdx + tickLen;
    } else {
      i++;
    }
  }
  return false;
}
