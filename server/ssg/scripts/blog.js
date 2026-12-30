/**
 * Tydora 公网博客轻量交互脚本（零框架依赖）：
 * - 深浅主题切换（记忆偏好，同步图标与 color-scheme）
 * - ⌘K / Ctrl+K 全局搜索（按展示标题、备用标题、标签、摘要或 slug 实时过滤 + 键盘导航）
 * - 首页标签筛选条（支持点击与 URL ?tag= 深链）
 * - 文章页顶部阅读进度条 + 右侧目录（TOC）滚动高亮
 * - 代码块一键复制
 */
(function () {
  var THEME_STORAGE_KEY = "tydora-theme-v2";
  var THEME_SNAPSHOT_KEY = "tydora-theme-snapshot-blog";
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
      var legacy = localStorage.getItem("blog-theme") || localStorage.getItem("tydora-web-theme");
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
    var input = document.getElementById("search-input");
    var results = document.getElementById("search-results");
    var closeButton = overlay ? overlay.querySelector("[data-close-search]") : null;
    var triggers = document.querySelectorAll("[data-open-search]");
    if (!overlay || !input || !results) return;

    var selectedIndex = -1;
    var currentItems = [];
    var returnFocus = null;
    var previousOverflow = "";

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
      var q = rawQuery.toLowerCase();
      var index = loadBlogIndex();
      var hits = index.filter(function (p) {
        if (!q) return true;
        var title = String(p.title || "").toLowerCase();
        var metadataTitle = String(p.metadataTitle || "").toLowerCase();
        var excerpt = String(p.excerpt || "").toLowerCase();
        var slug = String(p.slug || "").toLowerCase();
        var tags = Array.isArray(p.tags) ? p.tags.join(" ").toLowerCase() : "";
        return (
          title.indexOf(q) >= 0 ||
          metadataTitle.indexOf(q) >= 0 ||
          excerpt.indexOf(q) >= 0 ||
          tags.indexOf(q) >= 0 ||
          slug.indexOf(q) >= 0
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
        emptyTitle.textContent = rawQuery ? "未找到与“" + rawQuery + "”匹配的文章" : "暂无已发布文章";
        var emptyHint = document.createElement("span");
        emptyHint.textContent = rawQuery ? "请尝试标题、标签或摘要中的其他关键词。" : "文章正式发布后会出现在搜索结果中。";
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

        var titleEl = document.createElement("span");
        titleEl.className = "search-item-title";
        titleEl.textContent = post.title || post.slug || "";

        var dateEl = document.createElement("span");
        dateEl.className = "search-item-date";
        dateEl.textContent = post.date || "";

        head.appendChild(titleEl);
        if (post.docType === "slides") {
          var typeEl = document.createElement("span");
          typeEl.className = "search-item-type";
          typeEl.textContent = "Slides · " + String(post.slideCount || 0) + " 页";
          head.appendChild(typeEl);
        }
        head.appendChild(dateEl);
        link.appendChild(head);

        if (post.excerpt) {
          var exEl = document.createElement("div");
          exEl.className = "search-item-excerpt";
          exEl.textContent = post.excerpt;
          link.appendChild(exEl);
        }

        if (Array.isArray(post.tags) && post.tags.length > 0) {
          var tagsWrap = document.createElement("div");
          tagsWrap.className = "search-item-tags";
          post.tags.forEach(function (t) {
            var tagSpan = document.createElement("span");
            tagSpan.className = "search-item-tag";
            tagSpan.textContent = "#" + t;
            tagsWrap.appendChild(tagSpan);
          });
          link.appendChild(tagsWrap);
        }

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

    function openModal() {
      if (!overlay.hidden) return;
      returnFocus = document.activeElement;
      previousOverflow = document.body.style.overflow;
      document.body.style.overflow = "hidden";
      overlay.hidden = false;
      triggers.forEach(function (btn) { btn.setAttribute("aria-expanded", "true"); });
      input.setAttribute("aria-expanded", "true");
      input.value = "";
      renderList("");
      syncSearchViewport();
      window.setTimeout(function () {
        if (!overlay.hidden) input.focus();
      }, 10);
    }

    function closeModal() {
      if (overlay.hidden) return;
      overlay.hidden = true;
      document.body.style.overflow = previousOverflow;
      triggers.forEach(function (btn) { btn.setAttribute("aria-expanded", "false"); });
      input.setAttribute("aria-expanded", "false");
      input.removeAttribute("aria-activedescendant");
      if (returnFocus && returnFocus.isConnected && typeof returnFocus.focus === "function") {
        returnFocus.focus({ preventScroll: true });
      } else if (triggers[0]) {
        triggers[0].focus({ preventScroll: true });
      }
      returnFocus = null;
    }

    triggers.forEach(function (btn) {
      btn.addEventListener("click", openModal);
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
