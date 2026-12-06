import React, { useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Moon,
  PenLine,
  Sparkles,
  Sun,
} from "lucide-react";
import { BLOG_FRONTEND_URL } from "../../api/notesApi";
import { THEME_OPTIONS, type ThemeId } from "../../state/useTheme";

interface LoginViewProps {
  theme: ThemeId;
  onThemeChange: (next: ThemeId) => void;
  verifying: boolean;
  error: string | null;
  notice: string | null;
  onSubmit: (token: string) => Promise<boolean>;
  onClearError: () => void;
}

/**
 * 全屏独立登录页（无弹窗、无浮层卡片，直接融入写作工作台主题画布）。
 */
export default function LoginView({
  theme,
  onThemeChange,
  verifying,
  error,
  notice,
  onSubmit,
  onClearError,
}: LoginViewProps) {
  const [token, setToken] = useState("");
  const [showToken, setShowToken] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (verifying) return;
    const ok = await onSubmit(token);
    if (!ok) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  };

  return (
    <div className="login-page relative h-full w-full flex flex-col bg-[var(--bg-primary)] text-[var(--text-primary)] overflow-y-auto">
      {/* 顶部极淡主题光晕 */}
      <div className="login-ambient pointer-events-none absolute inset-x-0 top-0 h-72" aria-hidden />

      {/* 顶部轻导航：返回博客 + 主题切换 */}
      <header className="relative z-10 h-14 px-5 sm:px-8 flex items-center justify-between shrink-0">
        <a
          href={BLOG_FRONTEND_URL}
          className="inline-flex items-center gap-1.5 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>返回博客前台</span>
        </a>

        <div
          className="flex items-center gap-0.5 p-0.5 rounded-md bg-[var(--bg-secondary)]"
          role="group"
          aria-label="主题切换"
        >
          {THEME_OPTIONS.map((opt) => {
            const active = theme === opt.id;
            const Icon = opt.id === "white" ? Sun : opt.id === "dark" ? Moon : Sparkles;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => onThemeChange(opt.id)}
                title={`切换${opt.label}主题`}
                className={`px-2 py-1 rounded text-[11px] flex items-center gap-1 transition-colors cursor-pointer ${
                  active
                    ? "bg-[var(--bg-surface)] text-[var(--text-primary)] font-medium"
                    : "text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
                }`}
              >
                <Icon className="w-3 h-3" />
                <span>{opt.label}</span>
              </button>
            );
          })}
        </div>
      </header>

      {/* 居中编排区：去框化极简排布 */}
      <main className="relative z-10 flex-1 flex items-center justify-center px-6 pb-16">
        <div className="w-full max-w-[360px] space-y-8">
          {/* 品牌标识与副标题 */}
          <div className="space-y-3">
            <div className="inline-flex items-center gap-2 text-[var(--accent)]">
              <span className="w-8 h-8 rounded-lg bg-[var(--bg-secondary)] border border-[var(--border)]/40 flex items-center justify-center">
                <PenLine className="w-4 h-4" />
              </span>
              <span className="text-[11px] font-mono uppercase tracking-[0.2em] text-[var(--text-tertiary)]">
                Workspace
              </span>
            </div>
            <div className="space-y-1">
              <h1 className="text-2xl sm:text-[26px] font-bold tracking-tight text-[var(--text-primary)]">
                LOUHC's BLOG · 写作台
              </h1>
              <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
                验证博客管理密钥后进入工作台，开始整理与发布文章。
              </p>
            </div>
          </div>

          {notice && !error && (
            <div
              role="status"
              className="text-xs text-[var(--text-secondary)] bg-[var(--bg-secondary)]/80 border-l-2 border-[var(--accent)] px-3 py-2 rounded-r-md leading-relaxed"
            >
              {notice}
            </div>
          )}

          {/* 密钥输入表单 */}
          <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4" noValidate>
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs">
                <label htmlFor="tydora-login-token" className="font-medium text-[var(--text-primary)]">
                  管理密钥
                </label>
                <span className="font-mono text-[11px] text-[var(--text-tertiary)]">
                  /root/blog/token
                </span>
              </div>

              <div
                className={`flex items-center gap-2 h-11 px-3 rounded-lg bg-[var(--bg-secondary)] border transition-colors ${
                  error
                    ? "border-[var(--danger)]/75"
                    : "border-[var(--border)]/50 focus-within:border-[var(--accent)]"
                }`}
              >
                <KeyRound className="w-4 h-4 shrink-0 text-[var(--text-tertiary)]" />
                <input
                  id="tydora-login-token"
                  ref={inputRef}
                  type={showToken ? "text" : "password"}
                  value={token}
                  onChange={(e) => {
                    setToken(e.target.value);
                    if (error) onClearError();
                  }}
                  autoComplete="current-password"
                  spellCheck={false}
                  disabled={verifying}
                  placeholder="粘贴或输入管理 token"
                  className="flex-1 min-w-0 bg-transparent border-0 outline-none text-sm font-mono text-[var(--text-primary)] placeholder:font-sans placeholder:text-xs placeholder:text-[var(--text-tertiary)] disabled:opacity-60"
                />
                <button
                  type="button"
                  onClick={() => setShowToken((v) => !v)}
                  title={showToken ? "隐藏密钥" : "显示密钥"}
                  aria-label={showToken ? "隐藏密钥" : "显示密钥"}
                  className="p-1 rounded text-[var(--text-tertiary)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                >
                  {showToken ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>

              {error && (
                <div
                  role="alert"
                  className="flex items-center gap-1.5 text-xs text-[var(--danger)] pt-0.5"
                >
                  <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                  <span>{error}</span>
                </div>
              )}
            </div>

            <button
              type="submit"
              disabled={verifying}
              className="w-full h-11 px-4 rounded-lg bg-[var(--accent)] text-[var(--bg-secondary)] text-sm font-semibold flex items-center justify-center gap-2 hover:opacity-90 transition-opacity cursor-pointer disabled:opacity-55 disabled:pointer-events-none"
            >
              {verifying ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>正在验证密钥...</span>
                </>
              ) : (
                <>
                  <span>进入写作台</span>
                  <ArrowRight className="w-4 h-4" />
                </>
              )}
            </button>
          </form>

          <p className="text-[11px] leading-relaxed text-[var(--text-tertiary)]">
            密钥仅保存于当前浏览器本地存储，可随时在工作台右上角菜单中退出登录。
          </p>
        </div>
      </main>
    </div>
  );
}
