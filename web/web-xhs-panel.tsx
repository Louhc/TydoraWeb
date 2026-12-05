// 網頁版小紅書卡片導出：遷自桌面 export/xiaohongshu（render/paginate/themes/fonts/hooks 原样复用）。
// web 适配：save.ts（Tauri dialog/fs）→ 瀏覽器逐張下載 PNG；砍拖拽圖片位置/面板縮放/全屏/zoom（見審計清單）。
import { useEffect, useRef, useState } from "react";
import { useXhsSettings } from "@/export/xiaohongshu/useXhsSettings";
import { useXhsPreview } from "@/export/xiaohongshu/useXhsPreview";
import { buildXhsCards } from "@/export/xiaohongshu/render";
import { XHS_THEMES } from "@/export/xiaohongshu/themes";
import { XHS_FONT_OPTIONS } from "@/export/xiaohongshu/fonts";
import { XHS_FONT_SIZES, type XhsRatio } from "@/export/xiaohongshu/types";
import "@/export/xiaohongshu/XhsPreviewPanel.css";

const RATIOS: XhsRatio[] = ["3:4", "3:5", "1:1"];
const FONT_ZH: Record<string, string> = { system: "系统", wenkai: "文楷", xinxihei: "新晰黑", inter: "Inter", notoSans: "Noto Sans", segoe: "Segoe", roboto: "Roboto", sourceSans: "Source Sans" };

export default function WebXhsPanel({ open, onClose, content, title, getContentElement }: {
  open: boolean; onClose: () => void; content: string; title: string;
  getContentElement: () => HTMLElement | null;
}) {
  const { settings, updateSettings: update } = useXhsSettings();
  const [positions] = useState({});
  const { cards, building, error, rebuild } = useXhsPreview({
    enabled: open, content, settings, imagePositions: positions,
    getContentElement, editorTheme: "black-yellow", title,
  });
  const listRef = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => {
    const host = listRef.current;
    if (!host) return;
    host.replaceChildren(...cards.map((c) => {
      const wrap = document.createElement("div");
      wrap.className = "xhs-card-item";
      const view = document.createElement("div");
      view.className = "xhs-card-view";
      view.appendChild(c.el);
      wrap.appendChild(view);
      return wrap;
    }));
  }, [cards]);

  const download = async (onlyIndex?: number) => {
    setBusy(true); setMsg(null);
    try {
      const { cards: pngs, warnings } = await buildXhsCards({
        getContentElement, editorTheme: "black-yellow", settings, title, imagePositions: positions,
      }, onlyIndex);
      const list = onlyIndex === undefined ? pngs : pngs.filter((c) => c && c.index === onlyIndex);
      for (const c of list) {
        if (!c) continue;
        const a = document.createElement("a");
        a.href = c.pngDataUrl;
        a.download = `${title || "卡片"}-${c.isCover ? "封面" : String(c.index + 1).padStart(2, "0")}.png`;
        document.body.appendChild(a); a.click(); a.remove();
        await new Promise((r) => setTimeout(r, 350));
      }
      setMsg(`已下载 ${list.length} 张${warnings.length ? `（警告 ${warnings.length}）` : ""}`);
    } catch (e) {
      setMsg("导出失败：" + (e as Error).message);
    } finally { setBusy(false); }
  };

  if (!open) return null;
  return (
    <div className="xhs-panel" style={{ position: "fixed", top: 0, right: 0, bottom: 0, width: 420, zIndex: 60, display: "flex", flexDirection: "column" }}>
      <div className="xhs-panel-header">
        <span className="xhs-panel-title">小红书卡片</span>
        <button className="xhs-header-close" onClick={onClose} title="关闭">✕</button>
      </div>
      <div className="xhs-toolbar">
        <div className="xhs-toolbar-row">
          <select className="xhs-select" value={settings.themeId} onChange={(e) => update({ themeId: e.target.value })}>
            {XHS_THEMES.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
          <div className="xhs-segmented xhs-segmented-ratio">
            {RATIOS.map((r) => (
              <button key={r} className={settings.ratio === r ? "active" : ""} onClick={() => update({ ratio: r })}>{r}</button>
            ))}
          </div>
          <select className="xhs-select" value={settings.fontSize} onChange={(e) => update({ fontSize: Number(e.target.value) as any })}>
            {XHS_FONT_SIZES.map((s) => <option key={s} value={s}>{s}px</option>)}
          </select>
          <select className="xhs-select" value={settings.fontFamily} onChange={(e) => update({ fontFamily: e.target.value as any })}>
            {XHS_FONT_OPTIONS.map((o) => <option key={o.id} value={o.id}>{FONT_ZH[o.labelKey] ?? o.id}</option>)}
          </select>
          <label className="xhs-check" title="卡片上显示构图网格线">
            <input type="checkbox" checked={settings.gridLines} onChange={(e) => update({ gridLines: e.target.checked })} />网格
          </label>
          <label className="xhs-check" title="卡片页码">
            <input type="checkbox" checked={settings.pageNumber} onChange={(e) => update({ pageNumber: e.target.checked })} />页码
          </label>
        </div>
      </div>
      <div className="xhs-status">
        <div className="xhs-status-row">
          {building ? <span className="xhs-status-building">构建中…</span>
            : error ? <span className="xhs-status-error">错误：{error}</span>
            : <span className="xhs-status-count">{cards.length} 张卡片</span>}
          <span className="xhs-status-actions">
            <button className="xhs-action-btn" onClick={rebuild} disabled={building || busy}>重新生成</button>
            <button className="xhs-action-btn xhs-action-primary" onClick={() => download()} disabled={building || busy || !cards.length}>下载全部</button>
          </span>
        </div>
        {msg && <div className="xhs-action-ok">{msg}</div>}
      </div>
      <div ref={listRef} style={{ flex: 1, overflowY: "auto", padding: 12, display: "flex", flexDirection: "column", gap: 12 }} />
    </div>
  );
}
