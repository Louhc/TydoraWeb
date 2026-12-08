import { IS_DEMO } from "../api/notesApi";

/**
 * 同源多标签页文档实时同步通道（BroadcastChannel 优先，降级 localStorage storage 事件）：
 * - `doc-edit`：一侧正在输入标题/正文时低延迟广播，另一侧打开同 slug 且无本地未保存编辑时即时同步；
 * - `doc-saved`：服务端保存成功后广播最新内容与 `{ revision, docId, updated }`，同步乐观锁版本避免切页编辑触发 409；
 * - `note-meta` / `tree-changed`：同步发布、置顶、只读保护及新建/删除/重命名后的列表状态。
 */
export type TabSyncMessage =
  | {
      type: "doc-edit";
      tabId: string;
      slug: string;
      title: string;
      md: string;
      sentAt: number;
    }
  | {
      type: "doc-saved";
      tabId: string;
      slug: string;
      title: string;
      md: string;
      updated: number;
      revision: number;
      docId?: string;
    }
  | {
      type: "note-meta";
      tabId: string;
      slug: string;
      patch: {
        title?: string;
        updated?: number;
        published?: boolean;
        pinned?: boolean;
        pinnedAt?: number;
        protected?: boolean;
        canEdit?: boolean;
        owner?: string;
      };
    }
  | {
      type: "tree-changed";
      tabId: string;
      reason: "create" | "delete" | "rename" | "folder";
      deletedSlugs?: string[];
      renamed?: { from: string; to: string; title?: string };
    };

const CHANNEL_NAME = IS_DEMO ? "tydora-doc-sync:demo" : "tydora-doc-sync:prod";
const STORAGE_KEY = IS_DEMO ? "tydora-doc-sync-msg:demo" : "tydora-doc-sync-msg:prod";

function createTabId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export type TabSyncPayload = TabSyncMessage extends infer U
  ? U extends TabSyncMessage
    ? Omit<U, "tabId">
    : never
  : never;

export interface TabSyncBus {
  readonly tabId: string;
  post: (msg: TabSyncPayload) => void;
  subscribe: (handler: (msg: TabSyncMessage) => void) => () => void;
  dispose: () => void;
}

export function createTabSyncBus(): TabSyncBus {
  const tabId = createTabId();
  const listeners = new Set<(msg: TabSyncMessage) => void>();
  let channel: BroadcastChannel | null = null;

  const dispatch = (raw: unknown) => {
    if (!raw || typeof raw !== "object") return;
    const msg = raw as TabSyncMessage;
    if (!msg.type || msg.tabId === tabId) return;
    for (const fn of listeners) {
      try {
        fn(msg);
      } catch {
        // 隔离单监听器异常
      }
    }
  };

  if (typeof BroadcastChannel !== "undefined") {
    try {
      channel = new BroadcastChannel(CHANNEL_NAME);
      channel.onmessage = (evt) => dispatch(evt.data);
    } catch {
      channel = null;
    }
  }

  const onStorage = (evt: StorageEvent) => {
    if (evt.key !== STORAGE_KEY || !evt.newValue) return;
    try {
      dispatch(JSON.parse(evt.newValue));
    } catch {
      // ignore malformed payload
    }
  };

  if (!channel && typeof window !== "undefined") {
    window.addEventListener("storage", onStorage);
  }

  return {
    tabId,
    post(payload) {
      const msg = { ...payload, tabId } as TabSyncMessage;
      if (channel) {
        try {
          channel.postMessage(msg);
          return;
        } catch {
          // fallback to storage below
        }
      }
      if (typeof localStorage !== "undefined") {
        try {
          localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...msg, _nonce: Math.random() }));
        } catch {
          // ignore quota errors
        }
      }
    },
    subscribe(handler) {
      listeners.add(handler);
      return () => {
        listeners.delete(handler);
      };
    },
    dispose() {
      listeners.clear();
      if (channel) {
        try {
          channel.close();
        } catch {
          // ignore
        }
        channel = null;
      }
      if (typeof window !== "undefined") {
        window.removeEventListener("storage", onStorage);
      }
    },
  };
}
