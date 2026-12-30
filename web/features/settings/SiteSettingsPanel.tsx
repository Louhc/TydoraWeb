import { useEffect, useState } from "react";
import { RotateCcw, Save } from "lucide-react";
import {
  DEFAULT_SITE_CONFIG,
  normalizeSiteConfig,
  type SiteConfig,
  type SiteHeroSubtitleMode,
} from "@shared/site-config";
import { IS_DEMO, notesApi } from "../../api/notesApi";

export interface SiteSettingsPanelProps {
  isAdmin: boolean;
}

export default function SiteSettingsPanel({ isAdmin }: SiteSettingsPanelProps) {
  const canEdit = !IS_DEMO || isAdmin;
  const [saved, setSaved] = useState<SiteConfig>(DEFAULT_SITE_CONFIG);
  const [draft, setDraft] = useState<SiteConfig>(DEFAULT_SITE_CONFIG);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    const ac = new AbortController();
    setLoading(true);
    notesApi
      .getSiteConfig(ac.signal)
      .then((cfg) => {
        const clean = normalizeSiteConfig(cfg);
        setSaved(clean);
        setDraft(clean);
      })
      .catch(() => {
        /* 离线或未授权时使用默认值 */
      })
      .finally(() => setLoading(false));
    return () => ac.abort();
  }, []);

  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);

  const handleSave = async () => {
    if (!canEdit || saving) return;
    setSaving(true);
    setNotice("");
    setError("");
    try {
      const res = await notesApi.saveSiteConfig(draft);
      const clean = normalizeSiteConfig(res);
      setSaved(clean);
      setDraft(clean);
      setNotice("已保存并重建前台静态博客。");
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : "保存站点配置失败");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      {!canEdit && (
        <div className="px-3.5 py-2.5 rounded-xl bg-amber-500/10 border border-amber-500/35 text-xs text-amber-300">
          当前为 Demo 访客模式，仅管理员解锁后可修改公网站点信息。
        </div>
      )}

      {/* 基础信息 */}
      <section className="rounded-xl bg-t-bg/55 border border-t-border/45 p-4 space-y-3">
        <h3 className="text-[11px] font-semibold text-[var(--text-tertiary)] uppercase tracking-wider">
          基础信息
        </h3>

        <label className="flex flex-col gap-1 text-xs text-[var(--text-secondary)]">
          <span>博客名称</span>
          <input
            type="text"
            data-site-title="1"
            disabled={!canEdit || loading}
            value={draft.siteTitle}
            onChange={(e) => setDraft({ ...draft, siteTitle: e.target.value })}
            placeholder="Tydora Blog"
            className="h-8 px-2.5 rounded-lg bg-[var(--bg-secondary)] border border-t-border/60 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--accent)] disabled:opacity-60"
          />
        </label>

        <label className="flex flex-col gap-1 text-xs text-[var(--text-secondary)]">
          <span>站点简介（SEO 描述 / 默认副标题）</span>
          <input
            type="text"
            data-site-desc="1"
            disabled={!canEdit || loading}
            value={draft.siteDescription}
            onChange={(e) => setDraft({ ...draft, siteDescription: e.target.value })}
            placeholder="Written & Rendered with Tydora"
            className="h-8 px-2.5 rounded-lg bg-[var(--bg-secondary)] border border-t-border/60 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--accent)] disabled:opacity-60"
          />
        </label>

        <label className="flex flex-col gap-1 text-xs text-[var(--text-secondary)]">
          <span>站点域名（用于 Canonical / OpenGraph，留空时读取环境变量）</span>
          <input
            type="url"
            data-site-origin="1"
            disabled={!canEdit || loading}
            value={draft.siteOrigin}
            onChange={(e) => setDraft({ ...draft, siteOrigin: e.target.value })}
            placeholder="https://example.com"
            className="h-8 px-2.5 rounded-lg bg-[var(--bg-secondary)] border border-t-border/60 text-xs font-mono text-[var(--text-primary)] outline-none focus:border-[var(--accent)] disabled:opacity-60"
          />
        </label>
      </section>

      {/* 首页副标题 / 一言 */}
      <section className="rounded-xl bg-t-bg/55 border border-t-border/45 p-4 space-y-3">
        <h3 className="text-[11px] font-semibold text-[var(--text-tertiary)] uppercase tracking-wider">
          首页副标题
        </h3>

        <label className="flex flex-col gap-1 text-xs text-[var(--text-secondary)]">
          <span>显示模式</span>
          <select
            data-site-hero-mode="1"
            disabled={!canEdit || loading}
            value={draft.heroSubtitleMode}
            onChange={(e) =>
              setDraft({ ...draft, heroSubtitleMode: e.target.value as SiteHeroSubtitleMode })
            }
            className="h-8 px-2.5 rounded-lg bg-[var(--bg-secondary)] border border-t-border/60 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--accent)] disabled:opacity-60"
          >
            <option value="static">静态文案（零外网依赖）</option>
            <option value="hitokoto">一言（点击切换随机句子）</option>
            <option value="none">不显示</option>
          </select>
        </label>

        {draft.heroSubtitleMode === "static" && (
          <label className="flex flex-col gap-1 text-xs text-[var(--text-secondary)]">
            <span>副标题文案（留空时沿用站点简介）</span>
            <input
              type="text"
              data-site-hero-subtitle="1"
              disabled={!canEdit || loading}
              value={draft.heroSubtitle}
              onChange={(e) => setDraft({ ...draft, heroSubtitle: e.target.value })}
              placeholder={draft.siteDescription || "Written & Rendered with Tydora"}
              className="h-8 px-2.5 rounded-lg bg-[var(--bg-secondary)] border border-t-border/60 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--accent)] disabled:opacity-60"
            />
          </label>
        )}
      </section>

      {/* 页脚与备案 */}
      <section className="rounded-xl bg-t-bg/55 border border-t-border/45 p-4 space-y-3">
        <h3 className="text-[11px] font-semibold text-[var(--text-tertiary)] uppercase tracking-wider">
          页脚与备案
        </h3>

        <label className="flex flex-col gap-1 text-xs text-[var(--text-secondary)]">
          <span>版权文案（留空时自动生成 © 年份 博客名称）</span>
          <input
            type="text"
            data-site-footer="1"
            disabled={!canEdit || loading}
            value={draft.footerText}
            onChange={(e) => setDraft({ ...draft, footerText: e.target.value })}
            placeholder={`© ${new Date().getFullYear()} ${draft.siteTitle || "Tydora Blog"}`}
            className="h-8 px-2.5 rounded-lg bg-[var(--bg-secondary)] border border-t-border/60 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--accent)] disabled:opacity-60"
          />
        </label>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <label className="flex flex-col gap-1 text-xs text-[var(--text-secondary)]">
            <span>ICP 备案号（留空时不显示）</span>
            <input
              type="text"
              data-site-icp-text="1"
              disabled={!canEdit || loading}
              value={draft.icpText}
              onChange={(e) => setDraft({ ...draft, icpText: e.target.value })}
              placeholder="例如：浙ICP备xxxxxxxx号"
              className="h-8 px-2.5 rounded-lg bg-[var(--bg-secondary)] border border-t-border/60 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--accent)] disabled:opacity-60"
            />
          </label>

          <label className="flex flex-col gap-1 text-xs text-[var(--text-secondary)]">
            <span>备案跳转链接</span>
            <input
              type="url"
              data-site-icp-url="1"
              disabled={!canEdit || loading}
              value={draft.icpUrl}
              onChange={(e) => setDraft({ ...draft, icpUrl: e.target.value })}
              placeholder="https://beian.miit.gov.cn/"
              className="h-8 px-2.5 rounded-lg bg-[var(--bg-secondary)] border border-t-border/60 text-xs font-mono text-[var(--text-primary)] outline-none focus:border-[var(--accent)] disabled:opacity-60"
            />
          </label>
        </div>

        <label className="inline-flex items-center gap-2 text-xs text-[var(--text-secondary)] cursor-pointer select-none pt-0.5">
          <input
            type="checkbox"
            data-site-powered-by="1"
            disabled={!canEdit || loading}
            checked={draft.showPoweredBy}
            onChange={(e) => setDraft({ ...draft, showPoweredBy: e.target.checked })}
            className="accent-[var(--accent)] cursor-pointer"
          />
          <span>页脚显示 “Written &amp; Rendered with .tydora”</span>
        </label>
      </section>

      {/* 公网关于页内容 */}
      <section className="rounded-xl bg-t-bg/55 border border-t-border/45 p-4 space-y-2.5">
        <h3 className="text-[11px] font-semibold text-[var(--text-tertiary)] uppercase tracking-wider">
          公网关于页（/about.html）
        </h3>
        <label className="flex flex-col gap-1 text-xs text-[var(--text-secondary)]">
          <span>自定义内容（支持 Markdown / 公式 / 链接，留空时展示默认介绍）</span>
          <textarea
            rows={5}
            data-site-about-md="1"
            disabled={!canEdit || loading}
            value={draft.aboutMarkdown}
            onChange={(e) => setDraft({ ...draft, aboutMarkdown: e.target.value })}
            placeholder="例如：你好，这里是我的数字花园，记录技术笔记与随笔。"
            className="px-2.5 py-2 rounded-lg bg-[var(--bg-secondary)] border border-t-border/60 text-xs font-mono text-[var(--text-primary)] outline-none focus:border-[var(--accent)] resize-y disabled:opacity-60"
          />
        </label>
      </section>

      {/* 底部保存栏 */}
      <div className="sticky bottom-0 -mx-5 px-5 py-3 bg-[var(--bg-secondary)]/95 backdrop-blur border-t border-t-border/60 flex items-center justify-between gap-3 z-10">
        <div className="min-w-0 text-[11px]">
          {error ? (
            <span className="text-[var(--danger)]">{error}</span>
          ) : notice ? (
            <span className="text-[var(--accent)]">{notice}</span>
          ) : dirty ? (
            <span className="text-amber-400">有未保存的站点更改</span>
          ) : (
            <span className="text-[var(--text-tertiary)]">站点配置已同步</span>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {dirty && (
            <button
              type="button"
              onClick={() => {
                setDraft(saved);
                setError("");
                setNotice("");
              }}
              className="h-8 px-3 rounded-lg bg-[var(--bg-primary)] border border-t-border/60 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-1 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>放弃更改</span>
            </button>
          )}
          <button
            type="button"
            data-site-save="1"
            disabled={!canEdit || saving || loading}
            onClick={() => void handleSave()}
            className="h-8 px-4 rounded-lg bg-[var(--accent)] text-[var(--bg-primary)] text-xs font-medium hover:opacity-90 disabled:opacity-50 inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Save className="w-3.5 h-3.5" />
            <span>{saving ? "保存中..." : "保存"}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
