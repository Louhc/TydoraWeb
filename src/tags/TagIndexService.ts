// src/tags/TagIndexService.ts
// 纯内存标签索引服务（已剥离 Tauri 磁盘扫描，支持增量更新与订阅通知）

import { stripInlineHtml } from "../utils/markdownText";

/** 解析 Markdown 文本中的所有 #标签 */
export function parseTags(content: string): string[] {
  const tags = new Set<string>();
  // 必须先剥掉行内 HTML：避免 <span data-color="#e03131"> 等颜色十六进制被误认成标签
  const regex = /(?<=^|\s|[\(\[\{，,。！？；;：:"'`])#([^\s#\]\)\}，,。！？；;：:"'`、/\\]+(?:\/[^\s#\]\)\}，,。！？；;：:"'`、/\\]+)*)/g;
  let match: RegExpExecArray | null;
  const text = stripInlineHtml(content);
  while ((match = regex.exec(text)) !== null) {
    const tag = match[1].trim();
    if (tag && !/^\d+$/.test(tag)) {
      tags.add(tag);
    }
  }
  return Array.from(tags);
}

/** 解析单个文件内容，抽取标签 */
export function extractTagsFromContent(content: string): string[] {
  const tags = new Set<string>();

  // 1. 从 frontmatter 的 tags 字段解析
  const frontmatterMatch = content.match(/^---\s*\n([\s\S]*?)\n---/);
  if (frontmatterMatch) {
    const fm = frontmatterMatch[1];
    const tagsLineMatch = fm.match(/^tags:\s*\[([^\]]*)\]/m) || fm.match(/^tags:\s*([^\n]*)/m);
    if (tagsLineMatch) {
      const raw = tagsLineMatch[1] || "";
      raw.split(/[,，\s]+/).forEach((t) => {
        const clean = t.trim().replace(/^['"](.*)['"]$/, "$1");
        if (clean) tags.add(clean.replace(/^#/, ""));
      });
    }
    // YAML 列表风格
    const listMatches = [...fm.matchAll(/^\s*-\s*#?([^\n#]+)/gm)];
    listMatches.forEach((m) => {
      const clean = m[1].trim().replace(/^['"](.*)['"]$/, "$1");
      if (clean) tags.add(clean);
    });
  }

  // 2. 从正文解析 #标签
  const body = frontmatterMatch ? content.slice(frontmatterMatch[0].length) : content;
  parseTags(body).forEach((t) => tags.add(t));

  return Array.from(tags);
}

export interface TagIndex {
  /** 文件路径 / slug → 该文件的标签列表 */
  fileTags: Map<string, string[]>;
  /** 标签名 → 使用该标签的文件路径 / slug 列表 */
  tagFiles: Map<string, string[]>;
  /** 标签使用次数（用于排序） */
  tagCount: Map<string, number>;
}

/** 归一化仓库路径：反斜杠→斜杠、小写、去掉尾部斜杠。空串返回 null。 */
function normalizeVaultPath(p: string | null | undefined): string | null {
  if (!p) return null;
  const norm = p.replace(/\\/g, "/").toLowerCase().replace(/\/+$/, "");
  return norm || null;
}

class TagIndexServiceImpl {
  private index: TagIndex = {
    fileTags: new Map(),
    tagFiles: new Map(),
    tagCount: new Map(),
  };

  private listeners = new Set<() => void>();
  private version = 0;

  /** 当前活动仓库（归一化路径）；所有查询按该前缀过滤（Web 默认 null 不过滤） */
  private activeVaultPrefix: string | null = null;

  /** 订阅索引变更（返回取消订阅函数，可配合 useSyncExternalStore / useEffect 使用） */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** 获取单调递增的版本号，便于 React useSyncExternalStore 快照比较 */
  getVersion(): number {
    return this.version;
  }

  private emit(): void {
    this.version++;
    for (const listener of this.listeners) {
      try {
        listener();
      } catch (e) {
        console.error("[TagIndexService] subscriber error:", e);
      }
    }
  }

  /** 设置当前活动仓库路径（null 表示不过滤） */
  setActiveVault(vaultPath: string | null): void {
    this.activeVaultPrefix = normalizeVaultPath(vaultPath);
    this.emit();
  }

  private inActiveVault(filePath: string): boolean {
    const prefix = this.activeVaultPrefix;
    if (!prefix) return true;
    const norm = filePath.replace(/\\/g, "/").toLowerCase();
    return norm.startsWith(prefix + "/");
  }

  /**
   * 增量新增或更新单篇笔记的标签索引，并通知订阅者。
   */
  upsertNote(slug: string, _title: string, md: string): void {
    if (!slug) return;
    this.addFileTagsInternalSync(slug, md);
  }

  /**
   * 增量移除单篇笔记的标签索引，并通知订阅者。
   */
  removeNote(slug: string): void {
    if (!slug) return;
    this.removeFile(slug);
  }

  /** 已有内容字符串时，同步写入标签索引 */
  addFileTagsInternalSync(filePath: string, content: string): void {
    this.removeFileTagsInternal(filePath);

    const tags = extractTagsFromContent(content);
    if (tags.length > 0) {
      this.index.fileTags.set(filePath, tags);
      for (const tag of tags) {
        const files = this.index.tagFiles.get(tag) || [];
        if (!files.includes(filePath)) {
          files.push(filePath);
          this.index.tagFiles.set(tag, files);
        }
        this.index.tagCount.set(tag, (this.index.tagCount.get(tag) || 0) + 1);
      }
    }

    this.emit();
  }

  private removeFileTagsInternal(filePath: string): void {
    const oldTags = this.index.fileTags.get(filePath);
    if (oldTags) {
      for (const tag of oldTags) {
        const files = this.index.tagFiles.get(tag);
        if (files) {
          const filtered = files.filter((f) => f !== filePath);
          if (filtered.length === 0) {
            this.index.tagFiles.delete(tag);
            this.index.tagCount.delete(tag);
          } else {
            this.index.tagFiles.set(tag, filtered);
            this.index.tagCount.set(tag, filtered.length);
          }
        }
      }
      this.index.fileTags.delete(filePath);
    }
  }

  /** 将索引序列化为 JSON */
  serialize(): string {
    return JSON.stringify({
      fileTags: Array.from(this.index.fileTags.entries()),
      tagFiles: Array.from(this.index.tagFiles.entries()),
      tagCount: Array.from(this.index.tagCount.entries()),
    });
  }

  /** 从 JSON 反序列化恢复索引 */
  deserialize(json: string): void {
    try {
      const data = JSON.parse(json) as {
        fileTags?: Array<[string, string[]]>;
        tagFiles?: Array<[string, string[]]>;
        tagCount?: Array<[string, number]>;
      };
      this.index.fileTags = new Map(data.fileTags || []);
      this.index.tagFiles = new Map(data.tagFiles || []);
      this.index.tagCount = new Map(data.tagCount || []);
      this.emit();
    } catch {
      // 数据损坏时忽略
    }
  }

  /** 索引是否为空 */
  isEmpty(): boolean {
    return this.index.fileTags.size === 0;
  }

  /** 从索引中移除文件 */
  removeFile(filePath: string): void {
    this.removeFileTagsInternal(filePath);
    this.emit();
  }

  /** 获取所有标签，按使用次数排序 */
  getAllTags(): string[] {
    const counts: Array<[string, number]> = [];
    for (const [tag, files] of this.index.tagFiles) {
      const n = this.activeVaultPrefix
        ? files.filter((f) => this.inActiveVault(f)).length
        : files.length;
      if (n > 0) counts.push([tag, n]);
    }
    return counts.sort((a, b) => b[1] - a[1]).map(([tag]) => tag);
  }

  /** 搜索标签（前缀匹配 + 包含匹配） */
  searchTags(query: string, limit = 20): string[] {
    const all = this.getAllTags();
    if (!query) return all.slice(0, limit);
    const lower = query.toLowerCase();
    const prefixMatches: string[] = [];
    const containsMatches: string[] = [];
    for (const tag of all) {
      const tl = tag.toLowerCase();
      if (tl.startsWith(lower)) {
        prefixMatches.push(tag);
      } else if (tl.includes(lower)) {
        containsMatches.push(tag);
      }
      if (prefixMatches.length + containsMatches.length >= limit) break;
    }
    return [...prefixMatches, ...containsMatches].slice(0, limit);
  }

  /** 获取单个文件的标签 */
  getFileTags(filePath: string): string[] {
    return this.index.fileTags.get(filePath) || [];
  }

  /** 获取使用某标签的所有文件 */
  getTagFiles(tag: string): string[] {
    const files = this.index.tagFiles.get(tag) || [];
    return this.activeVaultPrefix ? files.filter((f) => this.inActiveVault(f)) : files;
  }

  /** 获取标签使用次数 */
  getTagCount(tag: string): number {
    return this.getTagFiles(tag).length;
  }

  /** 遍历索引：文件路径 / slug → 标签列表 */
  getAllFileTagEntries(): Array<[string, string[]]> {
    const entries = Array.from(this.index.fileTags.entries());
    return this.activeVaultPrefix
      ? entries.filter(([p]) => this.inActiveVault(p))
      : entries;
  }

  /** 清空索引 */
  clear(): void {
    this.index = {
      fileTags: new Map(),
      tagFiles: new Map(),
      tagCount: new Map(),
    };
    this.emit();
  }
}

export const TagIndexService = new TagIndexServiceImpl();
