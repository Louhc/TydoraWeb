// src/wikilink/LinkIndexService.ts
// 纯内存双向链接索引服务（已剥离 Tauri 磁盘扫描，支持增量更新与订阅通知）

import { parseWikiLinks } from "./LinkParser";

export interface LinkIndex {
  // 出链：文件路径 / slug → 该文件包含的所有链接目标笔记名
  outlinks: Map<string, string[]>;
  // 反向链接：笔记名 → 引用它的所有文件路径 / slug 列表
  backlinks: Map<string, string[]>;
  // 文件名索引：笔记名 → 文件路径 / slug（用于查找文件）
  fileByName: Map<string, string>;
  // 图片文件名索引（含扩展名，大小写不敏感）：完整文件名 → 文件路径（用于解析 ![[图片]] 嵌入）
  imageByName: Map<string, string>;
}

/** 常见图片扩展名（用于识别 ![[xxx.png]] 之类的嵌入图片） */
const IMAGE_EXTENSIONS = new Set([
  "png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "avif", "ico",
  "heic", "heif", "tif", "tiff", "apng", "jfif", "pjpeg", "jxl",
]);

class LinkIndexServiceImpl {
  private index: LinkIndex = {
    outlinks: new Map(),
    backlinks: new Map(),
    fileByName: new Map(),
    imageByName: new Map(),
  };

  private listeners = new Set<() => void>();
  private version = 0;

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
        console.error("[LinkIndexService] subscriber error:", e);
      }
    }
  }

  /**
   * 增量新增或更新单篇笔记的链接索引。
   * 会自动清理该 slug 的旧标题映射与旧反链，再写入新标题与新链接，并通知订阅者。
   */
  upsertNote(slug: string, title: string, md: string): void {
    if (!slug) return;
    const noteName = title || slug;

    // 若同一 slug 的标题变更，先清理旧的 title -> slug 映射，避免残留脏条目
    for (const [name, path] of this.index.fileByName) {
      if (path === slug && name !== noteName) {
        this.index.fileByName.delete(name);
      }
    }

    this.addFileLinksInternal(slug, noteName, md);
  }

  /**
   * 增量移除单篇笔记的链接索引，并通知订阅者。
   */
  removeNote(slug: string): void {
    if (!slug) return;
    this.removeFile(slug);
  }

  /**
   * 已有内容字符串时，同步把 wiki 链接解析结果写入内存索引。
   */
  addFileLinksInternal(filePath: string, noteName: string, content: string): void {
    // 先清旧反链，避免同一文件重复入索引导致反链重复
    const oldTargets = this.index.outlinks.get(filePath) || [];
    for (const oldTarget of oldTargets) {
      const sources = this.index.backlinks.get(oldTarget);
      if (sources) {
        const filtered = sources.filter((s) => s !== filePath);
        if (filtered.length === 0) {
          this.index.backlinks.delete(oldTarget);
        } else {
          this.index.backlinks.set(oldTarget, filtered);
        }
      }
    }

    const links = parseWikiLinks(content);
    const targets = links.map((l) => l.noteName);
    this.index.outlinks.set(filePath, targets);

    for (const target of targets) {
      const existing = this.index.backlinks.get(target) || [];
      if (!existing.includes(filePath)) {
        existing.push(filePath);
        this.index.backlinks.set(target, existing);
      }
    }

    // 同步刷新 fileByName：确保该文件能被 WikiLink 自动补全/反链查询定位
    const existingPath = this.index.fileByName.get(noteName);
    if (!existingPath || filePath.length <= existingPath.length) {
      this.index.fileByName.set(noteName, filePath);
    }

    this.emit();
  }

  /** 判断某个文件路径 / slug 是否已有出链记录 */
  isIndexed(filePath: string): boolean {
    return this.index.outlinks.has(filePath);
  }

  /** 幂等地同步 noteName → filePath，并清除该文件已经失效的展示标题别名。 */
  ensureFileByName(noteName: string, filePath: string): void {
    let changed = false;
    for (const [name, path] of this.index.fileByName) {
      if (path === filePath && name !== noteName) {
        this.index.fileByName.delete(name);
        changed = true;
      }
    }
    const existing = this.index.fileByName.get(noteName);
    if (!existing || filePath.length < existing.length) {
      this.index.fileByName.set(noteName, filePath);
      changed = true;
    }
    if (changed) this.emit();
  }

  /** 幂等地把图片名（小写，含扩展名）→ 图片路径写入 imageByName */
  ensureImageByName(lowerName: string, filePath: string): void {
    const existing = this.index.imageByName.get(lowerName);
    if (!existing || filePath.length < existing.length) {
      this.index.imageByName.set(lowerName, filePath);
      this.emit();
    }
  }

  /** 清空内存中的所有索引数据 */
  clear(): void {
    this.index = {
      outlinks: new Map(),
      backlinks: new Map(),
      fileByName: new Map(),
      imageByName: new Map(),
    };
    this.emit();
  }

  /** 移除文件的索引记录 */
  removeFile(filePath: string): void {
    // 清理出链的反向链接
    const targets = this.index.outlinks.get(filePath) || [];
    for (const target of targets) {
      const sources = this.index.backlinks.get(target);
      if (sources) {
        const filtered = sources.filter((s) => s !== filePath);
        if (filtered.length === 0) {
          this.index.backlinks.delete(target);
        } else {
          this.index.backlinks.set(target, filtered);
        }
      }
    }
    this.index.outlinks.delete(filePath);

    // 清理文件名索引
    for (const [name, path] of this.index.fileByName) {
      if (path === filePath) {
        this.index.fileByName.delete(name);
      }
    }

    // 清理图片索引
    for (const [name, path] of this.index.imageByName) {
      if (path === filePath) {
        this.index.imageByName.delete(name);
      }
    }

    this.emit();
  }

  /** 获取笔记的反向链接 */
  getBacklinks(noteName: string): string[] {
    return this.index.backlinks.get(noteName) || [];
  }

  /** 获取文件的出链 */
  getOutlinks(filePath: string): string[] {
    return this.index.outlinks.get(filePath) || [];
  }

  /** 获取文件的出链（对路径书写风格健壮） */
  getOutlinksForFile(filePath: string): string[] {
    const direct = this.index.outlinks.get(filePath);
    if (direct) return direct;
    const key = this.normalizePathKey(filePath);
    for (const [p, targets] of this.index.outlinks) {
      if (this.normalizePathKey(p) === key) return targets;
    }
    return [];
  }

  /**
   * 找出“反向链接来源”：任何文件的出链目标命中候选笔记名之一
   * （大小写无关、分隔符无关）即视为引用。返回去重后的源文件路径列表。
   */
  findFilesReferencing(candidateNames: string[]): string[] {
    if (candidateNames.length === 0) return [];
    const wanted = new Set(candidateNames.map((n) => this.normalizePathKey(n)));
    const seen = new Set<string>();
    const result: string[] = [];
    for (const [source, targets] of this.index.outlinks) {
      const hit = targets.some((t) => wanted.has(this.normalizePathKey(t)));
      if (hit) {
        const canonical = this.normalizePathKey(source);
        if (!seen.has(canonical)) {
          seen.add(canonical);
          result.push(source);
        }
      }
    }
    return result;
  }

  /** 把任意路径归一为「/」分隔的小写形式，用于跨书写风格的 key 比较 */
  private normalizePathKey(path: string): string {
    return path.replace(/\\/g, "/").toLowerCase();
  }

  /** 根据笔记名查找文件路径 / slug */
  findFileByNoteName(noteName: string): string | undefined {
    const exact = this.index.fileByName.get(noteName);
    if (exact) return exact;

    const lower = noteName.toLowerCase();
    let bestPath: string | undefined;
    let bestDepth = Infinity;
    for (const [key, path] of this.index.fileByName) {
      const basename = key.split("/").pop()?.toLowerCase();
      if (basename === lower) {
        const depth = key.split("/").length;
        if (depth < bestDepth) {
          bestDepth = depth;
          bestPath = path;
        }
      }
    }
    return bestPath;
  }

  /** 把 wiki 链接目标（原样文本）解析为实际文件路径 / slug */
  resolveTargetPath(raw: string): string | undefined {
    if (!raw) return undefined;
    const t = raw.replace(/\\/g, "/").replace(/#.*$/, "").trim();
    if (!t) return undefined;
    const dotIdx = t.lastIndexOf(".");
    const ext = dotIdx >= 0 ? t.slice(dotIdx + 1).toLowerCase() : "";
    const stripExt = (s: string) => (dotIdx > 0 ? s.slice(0, dotIdx) : s);

    if (ext && IMAGE_EXTENSIONS.has(ext)) {
      const img = this.findImageByBaseName(t);
      if (img) return img;
    }

    const note = this.findFileByNoteName(t);
    if (note) return note;

    const base = stripExt(t);
    if (base !== t) {
      const note2 = this.findFileByNoteName(base);
      if (note2) return note2;
      const img2 = this.findImageByBaseName(base);
      if (img2) return img2;
    }

    return this.index.fileByName.get(t);
  }

  /** 搜索笔记（用于自动补全） */
  searchNotes(query: string): { name: string; path: string }[] {
    const results: { name: string; path: string }[] = [];
    const lowerQuery = query.toLowerCase();

    for (const [name, path] of this.index.fileByName) {
      const basename = name.split("/").pop() || name;
      if (name.toLowerCase().includes(lowerQuery) || basename.toLowerCase().includes(lowerQuery)) {
        results.push({ name, path });
      }
    }

    return results;
  }

  /** 根据图片完整文件名（含扩展名）查找图片路径 */
  findImageByBaseName(name: string): string | undefined {
    const lower = name.toLowerCase();
    return this.index.imageByName.get(lower);
  }

  /** 将索引序列化为 JSON */
  serialize(): string {
    return JSON.stringify({
      outlinks: Array.from(this.index.outlinks.entries()),
      backlinks: Array.from(this.index.backlinks.entries()),
      fileByName: Array.from(this.index.fileByName.entries()),
      imageByName: Array.from(this.index.imageByName.entries()),
    });
  }

  /** 从 JSON 反序列化索引 */
  deserialize(json: string): void {
    try {
      const data = JSON.parse(json);
      this.index.outlinks = new Map(data.outlinks || []);
      this.index.backlinks = new Map(data.backlinks || []);
      this.index.fileByName = new Map(data.fileByName || []);
      this.index.imageByName = new Map(data.imageByName || []);
      this.emit();
    } catch {
      // 数据损坏，忽略
    }
  }

  /** 检查索引是否为空 */
  isEmpty(): boolean {
    return this.index.fileByName.size === 0;
  }
}

export const LinkIndexService = new LinkIndexServiceImpl();
