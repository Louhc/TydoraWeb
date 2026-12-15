// 网页版「导出为卡片」面板：复用桌面 export/xiaohongshu（render/paginate/themes/fonts/hooks）。
// 修复：此前错误将卡片 DOM 挂载在 .xhs-card-view（悬停按钮类 opacity:0; height:30px）内导致预览空白；
// 现对齐桌面端使用 .xhs-cards + .xhs-card-dom-host + 自适应缩放，支持单张下载与点击放大预览。
import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Download, Images, X } from "lucide-react";
import { useXhsSettings } from "@/export/xiaohongshu/useXhsSettings";
import { useXhsPreview } from "@/export/xiaohongshu/useXhsPreview";
import { buildXhsCards } from "@/export/xiaohongshu/render";
import { XHS_THEMES } from "@/export/xiaohongshu/themes";
import { XHS_FONT_OPTIONS } from "@/export/xiaohongshu/fonts";
import { XHS_FONT_SIZES, type XhsRatio } from "@/export/xiaohongshu/types";
import "@/export/xiaohongshu/XhsPreviewPanel.css";

const RATIOS: XhsRatio[] = ["3:4", "3:5", "1:1"];
const RATIO_SIZES: Record<XhsRatio, { width: number; height: number }> = {
  "3:4": { width: 450, height: 600 },
  "3:5": { width: 450, height: 750 },
  "1:1": { width: 600, height: 600 },
};

const FONT_ZH: Record<string, string> = {
  system: "系统",
  wenkai: "文楷",
  xinxihei: "新晰黑",
  inter: "Inter",
  notoSans: "Noto Sans",
  segoe: "Segoe",
  roboto: "Roboto",
  sourceSans: "Source Sans",
};

function applyHostScale(host: HTMLElement, k: number): void {
  const w = Number(host.dataset.logicalW) || 450;
  const h = Number(host.dataset.logicalH) || 600;
  host.style.width = `${Math.round(w * k)}px`;
  host.style.height = `${Math.round(h * k)}px`;
  const inner = host.firstElementChild as HTMLElement | null;
  if (inner) {
    inner.style.transform = `scale(${k})`;
    inner.style.transformOrigin = "top left";
  }
}

export default function WebXhsPanel({
  open,
  onClose,
  content,
  title,
  editorTheme = "black-yellow",
  getContentElement,
}: {
  open: boolean;
  onClose: () => void;
  content: string;
  title: string;
  editorTheme?: string;
  getContentElement: () => HTMLElement | null;
}) {
  const { settings, updateSettings: update } = useXhsSettings();
  const [positions] = useState({});
  const { cards, building, error, rebuild } = useXhsPreview({
    enabled: open,
    content,
    settings,
    imagePositions: positions,
    getContentElement,
    editorTheme,
    title,
  });

  const listRef = useRef<HTMLDivElement>(null);
  const zoomHostRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0.8);
  const scaleRef = useRef(0.8);
  scaleRef.current = scale;

  const [zoomIndex, setZoomIndex] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  // 关闭时复位放大态与提示消息
  useEffect(() => {
    if (!open) {
      setZoomIndex(null);
      setMsg(null);
    }
  }, [open]);

  // Esc 关闭放大预览或关闭面板
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        if (zoomIndex !== null) setZoomIndex(null);
        else onClose();
      } else if (zoomIndex !== null && e.key === "ArrowLeft") {
        setZoomIndex((i) => (i !== null && i > 0 ? i - 1 : i));
      } else if (zoomIndex !== null && e.key === "ArrowRight") {
        setZoomIndex((i) => (i !== null && i < cards.length - 1 ? i + 1 : i));
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, zoomIndex, cards.length, onClose]);

  // 按预览区可用宽度自适应缩放卡片
  useEffect(() => {
    if (!open) return;
    const el = listRef.current;
    if (!el) return;
    const size = RATIO_SIZES[settings.ratio];
    const compute = () => {
      const availW = Math.max(160, el.clientWidth - 40);
      setScale(Math.min(1, availW / size.width));
    };
    compute();
    const ro = new ResizeObserver(compute);
    ro.observe(el);
    return () => ro.disconnect();
  }, [open, settings.ratio]);

  // 将真实构建出的卡片 DOM 挂载到对应 .xhs-card-dom-host 并按比例缩放
  useEffect(() => {
    if (!open) return;
    const container = listRef.current;
    if (!container) return;
    const size = RATIO_SIZES[settings.ratio];
    container.querySelectorAll(".xhs-card-dom-host").forEach((n) => n.remove());
    cards.forEach((card) => {
      const item = container.querySelector<HTMLElement>(
        `.xhs-card-item[data-index="${card.index}"]`,
      );
      if (!item) return;
      const host = document.createElement("div");
      host.className = "xhs-card-dom-host";
      const logicalW = parseFloat(card.el.style.width) || size.width;
      const logicalH = parseFloat(card.el.style.height) || size.height;
      host.dataset.logicalW = String(logicalW);
      host.dataset.logicalH = String(logicalH);
      host.appendChild(card.el);
      item.appendChild(host);
      applyHostScale(host, scaleRef.current);
    });
  }, [open, cards, settings.ratio]);

  // 缩放比例变化时实时更新已有卡片宿主尺寸
  useEffect(() => {
    if (!open) return;
    const container = listRef.current;
    if (!container) return;
    container
      .querySelectorAll<HTMLElement>(".xhs-card-dom-host")
      .forEach((host) => applyHostScale(host, scale));
  }, [open, scale]);

  // 放大查看弹窗内克隆当前卡片并按视口自适应缩放
  useEffect(() => {
    if (!open || zoomIndex === null) return;
    const host = zoomHostRef.current;
    const card = cards[zoomIndex];
    if (!host || !card) return;
    const size = RATIO_SIZES[settings.ratio];
    const logicalW = parseFloat(card.el.style.width) || size.width;
    const logicalH = parseFloat(card.el.style.height) || size.height;
    const clone = card.el.cloneNode(true) as HTMLElement;
    clone.style.transform = "";
    host.replaceChildren(clone);
    const updateZoomScale = () => {
      const availW = Math.max(200, window.innerWidth - 72);
      const availH = Math.max(200, window.innerHeight - 108);
      const k = Math.min(1.35, availW / logicalW, availH / logicalH);
      host.style.width = `${Math.round(logicalW * k)}px`;
      host.style.height = `${Math.round(logicalH * k)}px`;
      clone.style.transform = `scale(${k})`;
      clone.style.transformOrigin = "top left";
    };
    updateZoomScale();
    window.addEventListener("resize", updateZoomScale);
    return () => window.removeEventListener("resize", updateZoomScale);
  }, [open, zoomIndex, cards, settings.ratio]);

  const download = useCallback(
    async (onlyIndex?: number) => {
      setBusy(true);
      setMsg(null);
      try {
        const { cards: pngs, warnings } = await buildXhsCards(
          {
            getContentElement,
            editorTheme,
            settings,
            title,
            imagePositions: positions,
          },
          onlyIndex,
        );
        const list =
          onlyIndex === undefined ? pngs : pngs.filter((c) => c && c.index === onlyIndex);
        for (const c of list) {
          if (!c) continue;
          const a = document.createElement("a");
          a.href = c.pngDataUrl;
          a.download = `${title || "卡片"}-${c.isCover ? "封面" : String(c.index + 1).padStart(2, "0")}.png`;
          document.body.appendChild(a);
          a.click();
          a.remove();
          await new Promise((r) => setTimeout(r, 350));
        }
        setMsg(
          `已下载 ${list.length} 张${warnings.length ? `（警告 ${warnings.length}）` : ""}`,
        );
      } catch (e) {
        setMsg("导出失败：" + (e as Error).message);
      } finally {
        setBusy(false);
      }
    },
    [getContentElement, editorTheme, settings, title, positions],
  );

  const modal = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (!open) return;
    const dialog = modal.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, [open]);

  if (!open) return null;

  const friendlyError =
    error === "XHS_SOURCE_MODE"
      ? "请先切换到即时渲染模式以生成卡片预览"
      : error;

  return (
    <dialog ref={modal} className="export-dialog xhs-panel" aria-label="小红书卡片"
      onCancel={event => { event.preventDefault(); onClose(); }}>
      <div className="xhs-options">
        <div className="xhs-panel-header">
          <Images className="w-4 h-4 xhs-panel-icon" />
          <span className="xhs-panel-title">导出为卡片</span>
          <button
            type="button"
            className="xhs-header-close ml-auto"
            onClick={onClose}
            title="关闭"
            aria-label="关闭导出卡片面板"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="xhs-toolbar">
          <div className="xhs-toolbar-row">
            <select
              className="xhs-select"
              value={settings.themeId}
              onChange={(e) => update({ themeId: e.target.value })}
            >
              {XHS_THEMES.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
            <div className="xhs-segmented xhs-segmented-ratio">
              {RATIOS.map((r) => (
                <button
                  key={r}
                  type="button"
                  className={settings.ratio === r ? "active" : ""}
                  onClick={() => update({ ratio: r })}
                >
                  {r}
                </button>
              ))}
            </div>
            <select
              className="xhs-select"
              value={settings.fontSize}
              onChange={(e) => update({ fontSize: Number(e.target.value) as any })}
            >
              {XHS_FONT_SIZES.map((s) => (
                <option key={s} value={s}>
                  {s}px
                </option>
              ))}
            </select>
            <select
              className="xhs-select"
              value={settings.fontFamily}
              onChange={(e) => update({ fontFamily: e.target.value as any })}
            >
              {XHS_FONT_OPTIONS.map((o) => (
                <option key={o.id} value={o.id}>
                  {FONT_ZH[o.labelKey] ?? o.id}
                </option>
              ))}
            </select>
            <label className="xhs-check" title="卡片上显示构图网格线">
              <input
                type="checkbox"
                checked={settings.gridLines}
                onChange={(e) => update({ gridLines: e.target.checked })}
              />
              网格
            </label>
            <label className="xhs-check" title="卡片页码">
              <input
                type="checkbox"
                checked={settings.pageNumber}
                onChange={(e) => update({ pageNumber: e.target.checked })}
              />
              页码
            </label>
          </div>
        </div>

        <div className="xhs-status">
          <div className="xhs-status-row">
            {building ? (
              <span className="xhs-status-building">正在生成预览…</span>
            ) : friendlyError ? (
              <span className="xhs-status-error">{friendlyError}</span>
            ) : (
              <span className="xhs-status-count">{cards.length} 张卡片</span>
            )}
            <span className="xhs-status-actions">
              <button
                type="button"
                className="xhs-action-btn"
                onClick={rebuild}
                disabled={building || busy}
              >
                重新生成
              </button>
              <button
                type="button"
                className="xhs-action-btn xhs-action-primary"
                onClick={() => void download()}
                disabled={building || busy || !cards.length}
              >
                {busy ? "导出中…" : "下载全部"}
              </button>
            </span>
          </div>
          {msg && <div className="xhs-action-ok">{msg}</div>}
        </div>
        <button className="export-cancel" onClick={onClose}>取消</button>
      </div>
        <div ref={listRef} className="xhs-cards pb-safe">
          {cards.map((card, i) => (
            <div
              key={`${card.index}-${cards.length}`}
              className="xhs-card-item"
              data-index={card.index}
              onClick={() => setZoomIndex(i)}
            >
              <button
                type="button"
                className="xhs-card-view"
                onClick={(e) => {
                  e.stopPropagation();
                  setZoomIndex(i);
                }}
              >
                放大
              </button>
              <button
                type="button"
                className="xhs-card-download"
                title={`下载第 ${card.index + 1} 张`}
                aria-label={`下载第 ${card.index + 1} 张`}
                disabled={busy}
                onClick={(e) => {
                  e.stopPropagation();
                  void download(card.index);
                }}
              >
                <Download className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
        </div>

      {/* 放大预览弹层 */}
      {zoomIndex !== null && cards[zoomIndex] && (
        <div
          className="xhs-zoom-overlay"
          onClick={() => setZoomIndex(null)}
        >
          <div className="xhs-zoom-body">
            <div className="xhs-zoom-stage" onClick={(e) => e.stopPropagation()}>
              <div ref={zoomHostRef} className="xhs-zoom-dom" />
              <button
                type="button"
                className="xhs-zoom-close"
                aria-label="关闭放大预览"
                onClick={() => setZoomIndex(null)}
              >
                <X className="w-4 h-4" />
              </button>
              {cards.length > 1 && (
                <>
                  <button
                    type="button"
                    className="xhs-zoom-nav xhs-zoom-prev"
                    aria-label="上一张"
                    disabled={zoomIndex <= 0}
                    onClick={() => setZoomIndex((i) => (i !== null && i > 0 ? i - 1 : i))}
                  >
                    <ChevronLeft className="w-5 h-5" />
                  </button>
                  <button
                    type="button"
                    className="xhs-zoom-nav xhs-zoom-next"
                    aria-label="下一张"
                    disabled={zoomIndex >= cards.length - 1}
                    onClick={() =>
                      setZoomIndex((i) =>
                        i !== null && i < cards.length - 1 ? i + 1 : i,
                      )
                    }
                  >
                    <ChevronRight className="w-5 h-5" />
                  </button>
                </>
              )}
              <div className="xhs-zoom-page">
                {zoomIndex + 1} / {cards.length}
              </div>
            </div>
          </div>
        </div>
      )}
    </dialog>
  );
}
