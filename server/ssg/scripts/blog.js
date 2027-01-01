/**
 * Tydora 公网博客轻量交互脚本（零框架依赖）：
 * - 深浅主题切换（记忆偏好，同步图标与 color-scheme）
 * - ⌘K / Ctrl+K 全局搜索（按展示标题、备用标题、标签、摘要或 slug 实时过滤 + 键盘导航）
 * - 首页标签筛选条（支持点击与 URL ?tag= 深链）
 * - 文章页顶部阅读进度条 + 右侧目录（TOC）滚动高亮
 * - 代码块一键复制
 */
(function () {
  var IS_DEMO = window.__TYDORA_THEME_INSTANCE__
    ? window.__TYDORA_THEME_INSTANCE__ === "demo"
    : location.pathname.indexOf("/demo/") === 0;
  var THEME_STORAGE_KEY = IS_DEMO ? "tydora-demo-theme-v2" : "tydora-theme-v2";
  var THEME_SNAPSHOT_KEY = IS_DEMO ? "tydora-demo-theme-snapshot-blog" : "tydora-theme-snapshot-blog";
  var SUN_SVG =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>';
  var MOON_SVG =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>';

  function getSiteThemes() {
    var list = window.__TYDORA_THEMES__;
    if (Array.isArray(list) && list.length > 0) return list;
    return [
      { id: "black-yellow", label: "黑黄", desc: "暖炭灰底 · 琥珀金", mode: "dark", colors: { bgPrimary: "#232325", bgSurface: "#2e2e31", accent: "#f6d679" } },
      { id: "white", label: "浅白", desc: "纯白纸面 · 钴蓝", mode: "light", colors: { bgPrimary: "#ffffff", bgSurface: "#eef2f7", accent: "#1d4ed8" } },
    ];
  }

  function readStoredPref() {
    try {
      var raw = localStorage.getItem(THEME_STORAGE_KEY);
      if (raw) {
        var parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object") return parsed;
      }
    } catch (_e) {}
    return {};
  }

  function getFrontendConfig() {
    var siteDef = window.__TYDORA_THEME_DEFAULTS__;
    if (siteDef && siteDef.frontend) {
      return {
        lightThemeId: siteDef.frontend.lightThemeId || "white",
        darkThemeId: siteDef.frontend.darkThemeId || "black-yellow",
      };
    }
    var stored = readStoredPref();
    if (stored.frontend && typeof stored.frontend === "object") {
      return {
        lightThemeId: stored.frontend.lightThemeId || "white",
        darkThemeId: stored.frontend.darkThemeId || "black-yellow",
      };
    }
    return { lightThemeId: "white", darkThemeId: "black-yellow" };
  }

  function readManualScheme() {
    var stored = readStoredPref();
    if (stored.frontendManualScheme === "light" || stored.frontendManualScheme === "dark") {
      return stored.frontendManualScheme;
    }
    try {
      var legacy = IS_DEMO ? null : (localStorage.getItem("blog-theme") || localStorage.getItem("tydora-web-theme"));
      if (legacy === "white" || legacy === "paper-warm" || legacy === "latte" || legacy === "sage-light") {
        return "light";
      }
    } catch (_e) {}
    return "dark";
  }

  function saveManualScheme(scheme, activeTheme) {
    try {
      var stored = readStoredPref();
      stored.frontendManualScheme = scheme;
      localStorage.setItem(THEME_STORAGE_KEY, JSON.stringify(stored));
      localStorage.setItem(
        THEME_SNAPSHOT_KEY,
        JSON.stringify({ id: activeTheme.id, mode: activeTheme.mode, vars: activeTheme.vars || {} }),
      );
    } catch (_e) {}
  }

  function resolveThemeById(id) {
    var themes = getSiteThemes();
    for (var i = 0; i < themes.length; i++) {
      if (themes[i].id === id) return themes[i];
    }
    return themes[0];
  }

  function applyFrontendTheme(cfg, scheme, persist) {
    var targetId = scheme === "light" ? cfg.lightThemeId : cfg.darkThemeId;
    var active = resolveThemeById(targetId);
    var root = document.documentElement;
    root.dataset.theme = active.id;
    root.style.colorScheme = active.mode === "light" ? "light" : "dark";
    if (active.vars && typeof active.vars === "object") {
      var keys = Object.keys(active.vars);
      for (var i = 0; i < keys.length; i++) {
        root.style.setProperty(keys[i], String(active.vars[keys[i]]));
      }
    }
    if (persist) {
      saveManualScheme(scheme, active);
    }
    var btn = document.getElementById("theme-toggle");
    if (btn) {
      btn.hidden = false;
      btn.style.display = "";
      btn.dataset.scheme = scheme;
      btn.innerHTML = scheme === "light" ? MOON_SVG : SUN_SVG;
      var label = scheme === "light" ? "切换到黑夜模式" : "切换到白天模式";
      btn.setAttribute("aria-label", label);
      btn.setAttribute("title", label);
    }
    return active;
  }

  function initTheme() {
    var cfg = getFrontendConfig();
    var manualScheme = readManualScheme();
    applyFrontendTheme(cfg, manualScheme, false);

    var btn = document.getElementById("theme-toggle");
    if (!btn) return;
    btn.addEventListener("click", function () {
      manualScheme = manualScheme === "light" ? "dark" : "light";
      applyFrontendTheme(cfg, manualScheme, true);
    });
  }

  // ── ⌘K / Ctrl+K 搜索弹窗 ──────────────────────────────────────────────
  function initSearch() {
    var overlay = document.getElementById("search-overlay");
    var modal = overlay ? overlay.querySelector(".search-modal") : null;
    var input = document.getElementById("search-input");
    var results = document.getElementById("search-results");
    var closeButton = overlay ? overlay.querySelector("[data-close-search]") : null;
    var typeButtons = overlay ? Array.prototype.slice.call(overlay.querySelectorAll("[data-search-type]")) : [];
    var triggers = document.querySelectorAll("[data-open-search]");
    if (!overlay || !input || !results) return;

    var selectedIndex = -1;
    var currentItems = [];
    var activeType = "all";
    var returnFocus = null;
    var previousOverflow = "";
    var closeTimer = 0;
    var isClosing = false;
    var prefersReducedMotion = function () {
      return !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
    };

    var ICON_DOC_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M16 13H8M16 17H8M10 9H8"/></svg>';
    var ICON_SLIDES_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/></svg>';
    var ICON_PAPER_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>';
    var ICON_LOCK_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>';
    var ICON_CAL_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/></svg>';

    function parseSearchQuery(raw) {
      var tags = [];
      var rest = String(raw || "").replace(/#([^\s#]+)/g, function (_m, tag) {
        if (tag) tags.push(tag.toLowerCase());
        return " ";
      });
      return {
        tags: tags,
        text: rest.replace(/\s+/g, " ").trim().toLowerCase(),
      };
    }

    function appendHighlightedText(parent, text, keyword) {
      var str = String(text || "");
      if (!keyword) {
        parent.textContent = str;
        return;
      }
      var lower = str.toLowerCase();
      var idx = lower.indexOf(keyword);
      if (idx < 0) {
        parent.textContent = str;
        return;
      }
      if (idx > 0) parent.appendChild(document.createTextNode(str.slice(0, idx)));
      var mark = document.createElement("mark");
      mark.className = "search-hit";
      mark.textContent = str.slice(idx, idx + keyword.length);
      parent.appendChild(mark);
      if (idx + keyword.length < str.length) {
        parent.appendChild(document.createTextNode(str.slice(idx + keyword.length)));
      }
    }

    function setActiveType(nextType) {
      activeType = nextType || "all";
      typeButtons.forEach(function (btn) {
        var on = btn.getAttribute("data-search-type") === activeType;
        btn.classList.toggle("is-active", on);
        btn.setAttribute("aria-selected", on ? "true" : "false");
      });
    }

    typeButtons.forEach(function (btn) {
      btn.addEventListener("click", function () {
        setActiveType(btn.getAttribute("data-search-type") || "all");
        renderList(input.value);
        input.focus();
      });
    });

    function loadBlogIndex() {
      var el = document.getElementById("blog-index");
      if (el && el.textContent) {
        try {
          var parsed = JSON.parse(el.textContent);
          if (Array.isArray(parsed)) return parsed;
        } catch (_e) {}
      }
      return Array.isArray(window.__blogIndex) ? window.__blogIndex : [];
    }

    function syncSearchViewport() {
      if (overlay.hidden) return;
      var viewport = window.visualViewport;
      overlay.style.height = (viewport ? viewport.height : window.innerHeight) + "px";
      overlay.style.top = (viewport ? viewport.offsetTop : 0) + "px";
      overlay.style.bottom = "auto";
    }

    function renderList(query) {
      var rawQuery = String(query || "").trim();
      var parsed = parseSearchQuery(rawQuery);
      var index = loadBlogIndex();
      var hits = index.filter(function (p) {
        var docType = p.docType || "normal";
        if (activeType !== "all" && docType !== activeType) return false;
        var postTags = Array.isArray(p.tags)
          ? p.tags.map(function (t) { return String(t).toLowerCase(); })
          : [];
        for (var i = 0; i < parsed.tags.length; i++) {
          var wantTag = parsed.tags[i];
          var matchedTag = postTags.some(function (t) { return t.indexOf(wantTag) >= 0; });
          if (!matchedTag) return false;
        }
        if (!parsed.text) return true;
        var title = String(p.title || "").toLowerCase();
        var metadataTitle = String(p.metadataTitle || "").toLowerCase();
        var excerpt = String(p.excerpt || "").toLowerCase();
        var slug = String(p.slug || "").toLowerCase();
        var tagsStr = postTags.join(" ");
        return (
          title.indexOf(parsed.text) >= 0 ||
          metadataTitle.indexOf(parsed.text) >= 0 ||
          excerpt.indexOf(parsed.text) >= 0 ||
          tagsStr.indexOf(parsed.text) >= 0 ||
          slug.indexOf(parsed.text) >= 0
        );
      });

      currentItems = hits;
      selectedIndex = hits.length ? 0 : -1;
      results.textContent = "";
      input.removeAttribute("aria-activedescendant");

      if (hits.length === 0) {
        var empty = document.createElement("div");
        empty.className = "search-empty";
        empty.setAttribute("role", "status");
        var emptyTitle = document.createElement("strong");
        emptyTitle.textContent = rawQuery ? "未找到与“" + rawQuery + "”匹配的内容" : "当前分类暂无已发布内容";
        var emptyHint = document.createElement("span");
        emptyHint.textContent = rawQuery ? "试试切换分类胶囊，或调整关键词 / #标签 条件。" : "文章正式发布后会出现在搜索结果中。";
        empty.appendChild(emptyTitle);
        empty.appendChild(emptyHint);
        results.appendChild(empty);
        return;
      }

      hits.forEach(function (post, idx) {
        var link = document.createElement("a");
        link.className = "search-item" + (idx === 0 ? " selected" : "");
        link.id = "search-result-" + idx;
        link.href = post.url || "#";
        link.setAttribute("role", "option");
        link.setAttribute("aria-selected", idx === 0 ? "true" : "false");

        var head = document.createElement("div");
        head.className = "search-item-head";

        var mainWrap = document.createElement("div");
        mainWrap.className = "search-item-main";

        var iconEl = document.createElement("span");
        iconEl.className = "search-item-icon";
        iconEl.innerHTML = post.encrypted
          ? ICON_LOCK_SVG
          : post.docType === "slides"
            ? ICON_SLIDES_SVG
            : post.docType === "paper"
              ? ICON_PAPER_SVG
              : ICON_DOC_SVG;
        mainWrap.appendChild(iconEl);

        var titleEl = document.createElement("span");
        titleEl.className = "search-item-title";
        appendHighlightedText(titleEl, post.title || post.slug || "", parsed.text);
        mainWrap.appendChild(titleEl);

        var badgeText = "";
        if (post.docType === "slides") {
          badgeText = "Slides · " + String(post.slideCount || 0) + " 页";
        } else if (post.docType === "paper") {
          badgeText = "论文笔记";
        } else if (post.slug && post.slug.indexOf("/") >= 0) {
          badgeText = post.slug.split("/").slice(0, -1).join(" · ");
        } else if (post.pinned) {
          badgeText = "置顶";
        }
        if (badgeText) {
          var badgeEl = document.createElement("span");
          badgeEl.className = "search-item-badge";
          badgeEl.textContent = badgeText;
          mainWrap.appendChild(badgeEl);
        }

        var dateEl = document.createElement("span");
        dateEl.className = "search-item-date";
        if (post.date) {
          dateEl.innerHTML = ICON_CAL_SVG;
          dateEl.appendChild(document.createTextNode(post.date));
        }

        head.appendChild(mainWrap);
        head.appendChild(dateEl);
        link.appendChild(head);

        if (post.excerpt) {
          var exEl = document.createElement("div");
          exEl.className = "search-item-excerpt";
          appendHighlightedText(exEl, post.excerpt, parsed.text);
          link.appendChild(exEl);
        }

        var foot = document.createElement("div");
        foot.className = "search-item-foot";

        var tagsWrap = document.createElement("div");
        tagsWrap.className = "search-item-tags";
        if (Array.isArray(post.tags) && post.tags.length > 0) {
          post.tags.slice(0, 4).forEach(function (t) {
            var tagBtn = document.createElement("button");
            tagBtn.type = "button";
            tagBtn.className = "search-item-tag";
            tagBtn.textContent = "#" + t;
            tagBtn.addEventListener("click", function (ev) {
              ev.preventDefault();
              ev.stopPropagation();
              var token = "#" + t;
              var cur = String(input.value || "").trim();
              if (cur.toLowerCase().indexOf(token.toLowerCase()) < 0) {
                input.value = cur ? token + " " + cur : token + " ";
                renderList(input.value);
              }
              input.focus();
            });
            tagsWrap.appendChild(tagBtn);
          });
        }
        foot.appendChild(tagsWrap);

        var enterHint = document.createElement("span");
        enterHint.className = "search-item-enter";
        enterHint.textContent = "↵ Enter 打开";
        foot.appendChild(enterHint);
        link.appendChild(foot);

        link.addEventListener("mouseenter", function () {
          setSelected(idx, false);
        });
        link.addEventListener("focus", function () {
          setSelected(idx, false);
        });
        results.appendChild(link);
      });
      input.setAttribute("aria-activedescendant", "search-result-0");
    }

    function setSelected(idx, moveFocus) {
      var nodes = results.querySelectorAll(".search-item");
      if (!nodes.length) {
        selectedIndex = -1;
        input.removeAttribute("aria-activedescendant");
        return;
      }
      selectedIndex = ((idx % nodes.length) + nodes.length) % nodes.length;
      nodes.forEach(function (n, i) {
        var selected = i === selectedIndex;
        n.classList.toggle("selected", selected);
        n.setAttribute("aria-selected", selected ? "true" : "false");
      });
      var active = nodes[selectedIndex];
      input.setAttribute("aria-activedescendant", active.id);
      if (active.scrollIntoView) active.scrollIntoView({ block: "nearest" });
      if (moveFocus) active.focus({ preventScroll: true });
    }

    var activeTrigger = null;

    function getTriggerRect(btn) {
      var target = btn || triggers[0];
      if (!target || typeof target.getBoundingClientRect !== "function") return null;
      var r = target.getBoundingClientRect();
      return r.width > 0 && r.height > 0 ? r : null;
    }

    function computeFlipTransform(fromRect, toRect) {
      var dx = fromRect.left - toRect.left;
      var dy = fromRect.top - toRect.top;
      var sx = fromRect.width / Math.max(1, toRect.width);
      var sy = fromRect.height / Math.max(1, toRect.height);
      return "translate3d(" + dx.toFixed(1) + "px, " + dy.toFixed(1) + "px, 0) scale(" + sx.toFixed(4) + ", " + sy.toFixed(4) + ")";
    }

    function openModal(triggerEl) {
      if (!overlay.hidden && !isClosing) return;
      if (!isClosing) {
        returnFocus = document.activeElement;
        previousOverflow = document.body.style.overflow;
        document.body.style.overflow = "hidden";
      }
      if (closeTimer) {
        window.clearTimeout(closeTimer);
        closeTimer = 0;
      }
      isClosing = false;
      activeTrigger = triggerEl && triggerEl.nodeType === 1 ? triggerEl : triggers[0] || null;
      var fromRect = !prefersReducedMotion() ? getTriggerRect(activeTrigger) : null;

      overlay.hidden = false;
      setActiveType("all");
      triggers.forEach(function (btn) { btn.setAttribute("aria-expanded", "true"); });
      input.setAttribute("aria-expanded", "true");
      input.value = "";
      renderList("");
      syncSearchViewport();

      if (modal && fromRect) {
        modal.style.transition = "none";
        modal.style.transform = "none";
        modal.style.opacity = "1";
        var toRect = modal.getBoundingClientRect();
        modal.style.transform = computeFlipTransform(fromRect, toRect);
        modal.style.opacity = "0.75";
        void modal.offsetWidth;
        modal.style.transition = "";
        modal.style.transform = "translate3d(0, 0, 0) scale(1, 1)";
        modal.style.opacity = "1";
      } else if (modal) {
        modal.style.transform = "";
        modal.style.opacity = "1";
      }

      void overlay.offsetWidth;
      overlay.classList.add("is-open");
      window.setTimeout(function () {
        if (!overlay.hidden && !isClosing) input.focus();
      }, 40);
    }

    function finishClose() {
      closeTimer = 0;
      isClosing = false;
      overlay.hidden = true;
      if (modal) {
        modal.style.transition = "";
        modal.style.transform = "";
        modal.style.opacity = "";
      }
      document.body.style.overflow = previousOverflow;
      if (returnFocus && returnFocus.isConnected && typeof returnFocus.focus === "function") {
        returnFocus.focus({ preventScroll: true });
      } else if (triggers[0]) {
        triggers[0].focus({ preventScroll: true });
      }
      returnFocus = null;
      activeTrigger = null;
    }

    function closeModal() {
      if (overlay.hidden || isClosing) return;
      isClosing = true;
      triggers.forEach(function (btn) { btn.setAttribute("aria-expanded", "false"); });
      input.setAttribute("aria-expanded", "false");
      input.removeAttribute("aria-activedescendant");

      var fromRect = !prefersReducedMotion() ? getTriggerRect(activeTrigger) : null;
      if (modal && fromRect) {
        var toRect = modal.getBoundingClientRect();
        modal.style.transform = computeFlipTransform(fromRect, toRect);
        modal.style.opacity = "0.2";
      }
      overlay.classList.remove("is-open");

      if (prefersReducedMotion()) {
        finishClose();
      } else {
        closeTimer = window.setTimeout(finishClose, 310);
      }
    }

    triggers.forEach(function (btn) {
      btn.addEventListener("click", function () { openModal(btn); });
    });
    if (closeButton) closeButton.addEventListener("click", closeModal);

    overlay.addEventListener("click", function (e) {
      if (e.target === overlay) closeModal();
    });

    overlay.addEventListener("keydown", function (e) {
      if (e.key === "Tab") {
        var focusable = [input];
        if (closeButton) focusable.push(closeButton);
        Array.prototype.forEach.call(results.querySelectorAll(".search-item"), function (item) {
          focusable.push(item);
        });
        var first = focusable[0];
        var last = focusable[focusable.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
        return;
      }
      if ((e.key === "ArrowDown" || e.key === "ArrowUp") &&
          (document.activeElement === input || (document.activeElement && document.activeElement.classList.contains("search-item")))) {
        e.preventDefault();
        var delta = e.key === "ArrowDown" ? 1 : -1;
        var moveFocus = document.activeElement && document.activeElement.classList.contains("search-item");
        setSelected(selectedIndex + delta, moveFocus);
      } else if (e.key === "Enter" && document.activeElement === input && currentItems[selectedIndex]) {
        e.preventDefault();
        window.location.href = currentItems[selectedIndex].url;
      }
    });

    input.addEventListener("input", function () {
      renderList(input.value);
    });

    document.addEventListener("keydown", function (e) {
      if ((e.metaKey || e.ctrlKey) && String(e.key).toLowerCase() === "k") {
        e.preventDefault();
        if (overlay.hidden) openModal();
        else closeModal();
      } else if (e.key === "Escape" && !overlay.hidden) {
        e.preventDefault();
        closeModal();
      }
    });

    if (window.visualViewport) {
      window.visualViewport.addEventListener("resize", syncSearchViewport);
      window.visualViewport.addEventListener("scroll", syncSearchViewport);
    }
    window.addEventListener("resize", syncSearchViewport);
  }

  // ── 首页标签筛选条 ────────────────────────────────────────────────────
  function initTagFilter() {
    var bar = document.getElementById("tag-filter");
    if (!bar) return;

    var pills = Array.prototype.slice.call(bar.querySelectorAll("button[data-tag]"));
    var items = Array.prototype.slice.call(document.querySelectorAll(".post-item[data-tags]"));
    var groups = Array.prototype.slice.call(document.querySelectorAll(".year-group"));
    var countBadge = document.getElementById("post-count-badge");
    var emptyNotice = document.getElementById("filter-empty");

    function applyTag(tag, syncUrl) {
      var target = String(tag || "");
      pills.forEach(function (btn) {
        var active = (btn.getAttribute("data-tag") || "") === target;
        btn.classList.toggle("active", active);
        btn.setAttribute("aria-pressed", active ? "true" : "false");
      });

      var visibleTotal = 0;
      items.forEach(function (item) {
        var raw = item.getAttribute("data-tags") || "";
        var tagList = raw ? raw.split("\u001f") : [];
        var show = !target || tagList.indexOf(target) >= 0;
        item.hidden = !show;
        if (show) visibleTotal++;
      });

      groups.forEach(function (group) {
        var hasVisible = group.querySelector(".post-item:not([hidden])") !== null;
        group.hidden = !hasVisible;
      });

      if (countBadge) {
        countBadge.textContent = visibleTotal + " 篇";
      }
      if (emptyNotice) {
        emptyNotice.hidden = visibleTotal > 0 || items.length === 0;
      }

      if (syncUrl && window.history && window.history.replaceState) {
        var url = new URL(window.location.href);
        if (target) url.searchParams.set("tag", target);
        else url.searchParams.delete("tag");
        window.history.replaceState(null, "", url.pathname + url.search + url.hash);
      }
    }

    bar.addEventListener("click", function (e) {
      var clear = e.target.closest("[data-clear-filter]");
      var btn = e.target.closest("button[data-tag]");
      if (!clear && !btn) return;
      applyTag(clear ? "" : btn.getAttribute("data-tag") || "", true);
    });

    bar.addEventListener("keydown", function (e) {
      if (["ArrowLeft", "ArrowRight", "Home", "End"].indexOf(e.key) < 0) return;
      var current = e.target.closest("button[data-tag]");
      if (!current) return;
      e.preventDefault();
      var index = pills.indexOf(current);
      var next = e.key === "Home" ? 0 : e.key === "End" ? pills.length - 1 :
        (index + (e.key === "ArrowRight" ? 1 : -1) + pills.length) % pills.length;
      pills[next].focus();
    });

    if (emptyNotice) {
      emptyNotice.addEventListener("click", function (e) {
        if (e.target.closest("[data-clear-filter]")) {
          applyTag("", true);
          if (pills[0]) pills[0].focus();
        }
      });
    }

    // 列表卡片内的标签也可直接点击筛选
    document.addEventListener("click", function (e) {
      var chip = e.target.closest("[data-filter-tag]");
      if (!chip) return;
      e.preventDefault();
      applyTag(chip.getAttribute("data-filter-tag") || "", true);
    });

    var initialTag = new URLSearchParams(window.location.search).get("tag");
    if (initialTag) {
      applyTag(initialTag, false);
    }
  }

  // ── 文章页阅读进度条 + TOC ScrollSpy + 回到顶部 + 代码复制 ──────────────
  function initArticleFeatures() {
    var bar = document.getElementById("reading-progress-bar");
    var tocLinks = Array.prototype.slice.call(document.querySelectorAll(".toc-link[data-toc]"));
    var headings = tocLinks
      .map(function (a) {
        return document.getElementById(a.getAttribute("data-toc"));
      })
      .filter(Boolean);

    if (bar || headings.length > 0) {
      var raf = 0;
      function updateScroll() {
        raf = 0;
        var doc = document.documentElement;
        var max = doc.scrollHeight - doc.clientHeight;
        if (bar) {
          var pct = max > 0 ? Math.min(100, Math.max(0, (doc.scrollTop / max) * 100)) : 0;
          bar.style.width = pct.toFixed(2) + "%";
        }
        if (headings.length > 0) {
          var activeId = headings[0].id;
          var activationOffset = window.innerWidth <= 1079 ? 132 : 120;
          for (var i = 0; i < headings.length; i++) {
            if (headings[i].getBoundingClientRect().top <= activationOffset) {
              activeId = headings[i].id;
            }
          }
          tocLinks.forEach(function (a) {
            var active = a.getAttribute("data-toc") === activeId;
            a.classList.toggle("active", active);
            if (active) a.setAttribute("aria-current", "location");
            else a.removeAttribute("aria-current");
          });
        }
      }
      function onScroll() {
        if (!raf) raf = window.requestAnimationFrame(updateScroll);
      }
      document.addEventListener("scroll", onScroll, { passive: true });
      window.addEventListener("resize", onScroll);
      updateScroll();
    }

    var topBtn = document.getElementById("back-to-top");
    if (topBtn) {
      topBtn.addEventListener("click", function () {
        window.scrollTo({ top: 0, behavior: "smooth" });
      });
    }

    var mobileToc = document.querySelector(".mobile-toc");
    if (mobileToc) {
      mobileToc.addEventListener("click", function (e) {
        var link = e.target.closest("a[data-toc]");
        if (!link) return;
        var target = document.getElementById(link.getAttribute("data-toc"));
        if (!target) return;
        e.preventDefault();
        mobileToc.removeAttribute("open");
        if (window.history && window.history.pushState) {
          window.history.pushState(null, "", "#" + encodeURIComponent(target.id));
        }
        target.setAttribute("tabindex", "-1");
        target.focus({ preventScroll: true });
        window.requestAnimationFrame(function () {
          target.scrollIntoView({ block: "start", behavior: "smooth" });
          onScroll();
        });
      });
    }

    document.addEventListener("click", function (e) {
      var btn = e.target.closest("[data-copy-code]");
      if (!btn) return;
      var block = btn.closest(".code-block");
      var codeEl = block ? block.querySelector("pre code") || block.querySelector("pre") : null;
      if (!codeEl) return;
      var text = codeEl.textContent || "";

      function showCopied() {
        btn.textContent = "已复制";
        btn.classList.add("copied");
        window.setTimeout(function () {
          btn.textContent = "复制";
          btn.classList.remove("copied");
        }, 1800);
      }

      function showCopyFailed() {
        btn.textContent = "复制失败";
        window.setTimeout(function () { btn.textContent = "复制"; }, 1800);
      }

      function fallbackCopy() {
        var ta = document.createElement("textarea");
        ta.value = text;
        ta.setAttribute("readonly", "");
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        var copied = false;
        try {
          copied = document.execCommand("copy");
        } catch (_err) {}
        document.body.removeChild(ta);
        if (copied) showCopied();
        else showCopyFailed();
      }

      var copySettled = false;
      var copyTimer = 0;
      function settleCopy(callback) {
        if (copySettled) return;
        copySettled = true;
        if (copyTimer) window.clearTimeout(copyTimer);
        callback();
      }

      if (navigator.clipboard && navigator.clipboard.writeText) {
        copyTimer = window.setTimeout(function () { settleCopy(fallbackCopy); }, 1000);
        navigator.clipboard.writeText(text).then(
          function () { settleCopy(showCopied); },
          function () { settleCopy(fallbackCopy); },
        );
      } else {
        fallbackCopy();
      }
    });
  }

  // ── 首页一言（Hitokoto） ─────────────────────────────────────────────
  function initHitokoto() {
    var box = document.getElementById("hero-hitokoto");
    if (!box) return;
    var textEl = box.querySelector(".hitokoto-text");
    var fromEl = box.querySelector(".hitokoto-from");
    var apiUrl = box.getAttribute("data-hitokoto-api") || "/api/hitokoto";
    if (!textEl || !fromEl) return;

    var FALLBACK_TEXT = "笔记、密码学、语言与随笔";
    var loading = false;

    function formatSource(fromWho, from) {
      var who = String(fromWho || "").trim();
      var work = String(from || "").trim();
      if (who && work && who !== work) return "—— " + who + " · " + work;
      if (who) return "—— " + who;
      if (work) return "—— " + work;
      return "";
    }

    function fetchSentence() {
      if (loading) return;
      loading = true;
      box.classList.add("is-loading");
      fetch(apiUrl, { headers: { Accept: "application/json" } })
        .then(function (res) {
          if (!res.ok) throw new Error("http_" + res.status);
          return res.json();
        })
        .then(function (data) {
          var sentence = data && typeof data.hitokoto === "string" ? data.hitokoto.trim() : "";
          if (!sentence) throw new Error("empty");
          textEl.textContent = sentence;
          var source = formatSource(data.from_who, data.from);
          if (source) {
            fromEl.textContent = source;
            fromEl.hidden = false;
          } else {
            fromEl.textContent = "";
            fromEl.hidden = true;
          }
        })
        .catch(function () {
          if (!textEl.textContent) {
            textEl.textContent = FALLBACK_TEXT;
            fromEl.textContent = "";
            fromEl.hidden = true;
          }
        })
        .finally(function () {
          loading = false;
          box.classList.remove("is-loading");
        });
    }

    box.addEventListener("click", fetchSentence);
    box.addEventListener("keydown", function (e) {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        fetchSentence();
      }
    });

    fetchSentence();
  }

  document.addEventListener("DOMContentLoaded", function () {
    initTheme();
    initHitokoto();
    initSearch();
    initTagFilter();
    initArticleFeatures();
  });
})();
