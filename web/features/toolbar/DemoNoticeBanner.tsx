import { Info, X } from "lucide-react";

export const DEMO_NOTICE_STORAGE_KEY = "tydora-demo-notice-dismissed";

export const DEMO_NOTICE_TEXT =
  "公开演示沙盒：所有文章和草稿均对其他访客可见。访客身份保存在当前浏览器中，有效期为 30 天。请勿存放密码、个人信息或其他敏感内容。";

interface DemoNoticeBannerProps {
  onDismiss: () => void;
}

/**
 * Demo 公开演示隐私与会话周期提示栏：
 * - 与服务端 `tydora_demo_guest` Cookie 30 天有效期保持一致；
 * - 移动端允许自然换行，禁止单行 truncate 截断隐私提醒；
 * - 关闭按钮保持可点击，关闭状态持久化于 sessionStorage。
 */
export default function DemoNoticeBanner({ onDismiss }: DemoNoticeBannerProps) {
  return (
    <div
      role="note"
      data-demo-notice="1"
      className="px-3 sm:px-4 py-2 sm:py-1.5 text-[11.5px] leading-relaxed text-[var(--text-secondary)] bg-[var(--bg-secondary)] border-b border-t-border/40 flex items-start sm:items-center justify-between sm:justify-center gap-2 shrink-0"
    >
      <div className="flex items-start sm:items-center gap-2 min-w-0">
        <Info
          className="w-3.5 h-3.5 text-[var(--accent)] shrink-0 mt-0.5 sm:mt-0"
          aria-hidden="true"
        />
        <span className="whitespace-normal break-words">{DEMO_NOTICE_TEXT}</span>
      </div>
      <button
        type="button"
        onClick={onDismiss}
        aria-label="关闭演示提示"
        className="p-1 -m-0.5 rounded text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
      >
        <X className="w-3.5 h-3.5" aria-hidden="true" />
      </button>
    </div>
  );
}
