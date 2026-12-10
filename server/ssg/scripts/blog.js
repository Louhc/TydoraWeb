/**
 * Tydora 公网博客轻量交互脚本（零框架依赖）：
 * - 深浅主题切换（记忆偏好，同步图标与 color-scheme）
 * - ⌘K / Ctrl+K 全局搜索（按展示标题、备用标题、标签、摘要或 slug 实时过滤 + 键盘导航）
 * - 首页标签筛选条（支持点击与 URL ?tag= 深链）
 * - 文章页顶部阅读进度条 + 右侧目录（TOC）滚动高亮
 * - 代码块一键复制
 */
(function () {
  var THEME_KEY = "blog-theme";
  var SUN_SVG =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>';
  var MOON_SVG =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>';

  function applyTheme(theme) {
    var next = theme === "white" ? "white" : "black-yellow";
    document.documentElement.dataset.theme = next;
    document.documentElement.style.colorScheme = next === "white" ? "light" : "dark";
    try {
      localStorage.setItem(THEME_KEY, next);
    } catch (_e) {}
    var btn = document.getElementById("theme-toggle");
    if (btn) {
      btn.innerHTML = next === "white" ? MOON_SVG : SUN_SVG;
      btn.setAttribute("aria-label", next === "white" ? "切换深色主题" : "切换浅色主题");
      btn.setAttribute("title", next === "white" ? "切换深色主题" : "切换浅色主题");
    }
  }

  function initTheme() {
    var current = document.documentElement.dataset.theme || "black-yellow";
    applyTheme(current);
    var btn = document.getElementById("theme-toggle");
    if (btn) {
      btn.addEventListener("click", function () {
        var cur = document.documentElement.dataset.theme || "black-yellow";
        applyTheme(cur === "white" ? "black-yellow" : "white");
      });
    }
  }

  // ── ⌘K / Ctrl+K 搜索弹窗 ──────────────────────────────────────────────
  function initSearch() {
    var overlay = document.getElementById("search-overlay");
    var input = document.getElementById("search-input");
    var results = document.getElementById("search-results");
    var triggers = document.querySelectorAll("[data-open-search]");
    if (!overlay || !input || !results) return;

    var selectedIndex = 0;
    var currentItems = [];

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

    function renderList(query) {
      var q = String(query || "").trim().toLowerCase();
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
      selectedIndex = 0;
      results.textContent = "";

      if (hits.length === 0) {
        var empty = document.createElement("div");
        empty.className = "search-empty";
        empty.textContent = "未找到匹配的文章";
        results.appendChild(empty);
        return;
      }

      hits.forEach(function (post, idx) {
        var link = document.createElement("a");
        link.className = "search-item" + (idx === 0 ? " selected" : "");
        link.href = post.url || "#";

        var head = document.createElement("div");
        head.className = "search-item-head";

        var titleEl = document.createElement("span");
        titleEl.className = "search-item-title";
        titleEl.textContent = post.title || post.slug || "";

        var dateEl = document.createElement("span");
        dateEl.className = "search-item-date";
        dateEl.textContent = post.date || "";

        head.appendChild(titleEl);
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
          setSelected(idx);
        });
        results.appendChild(link);
      });
    }

    function setSelected(idx) {
      var nodes = results.querySelectorAll(".search-item");
      if (!nodes.length) return;
      selectedIndex = ((idx % nodes.length) + nodes.length) % nodes.length;
      nodes.forEach(function (n, i) {
        n.classList.toggle("selected", i === selectedIndex);
      });
      var active = nodes[selectedIndex];
      if (active && active.scrollIntoView) {
        active.scrollIntoView({ block: "nearest" });
      }
    }

    function openModal() {
      overlay.hidden = false;
      input.value = "";
      renderList("");
      window.setTimeout(function () {
        input.focus();
      }, 10);
    }

    function closeModal() {
      overlay.hidden = true;
    }

    triggers.forEach(function (btn) {
      btn.addEventListener("click", openModal);
    });

    overlay.addEventListener("click", function (e) {
      if (e.target === overlay) closeModal();
    });

    input.addEventListener("input", function () {
      renderList(input.value);
    });

    input.addEventListener("keydown", function (e) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setSelected(selectedIndex + 1);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setSelected(selectedIndex - 1);
      } else if (e.key === "Enter" && currentItems[selectedIndex]) {
        e.preventDefault();
        window.location.href = currentItems[selectedIndex].url;
      }
    });

    document.addEventListener("keydown", function (e) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        if (overlay.hidden) openModal();
        else closeModal();
      } else if (e.key === "Escape" && !overlay.hidden) {
        closeModal();
      }
    });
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
        btn.classList.toggle("active", (btn.getAttribute("data-tag") || "") === target);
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
      var btn = e.target.closest("button[data-tag]");
      if (!btn) return;
      applyTag(btn.getAttribute("data-tag") || "", true);
    });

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
          for (var i = 0; i < headings.length; i++) {
            if (headings[i].getBoundingClientRect().top <= 120) {
              activeId = headings[i].id;
            }
          }
          tocLinks.forEach(function (a) {
            a.classList.toggle("active", a.getAttribute("data-toc") === activeId);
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

      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(showCopied, function () {});
      } else {
        var ta = document.createElement("textarea");
        ta.value = text;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        try {
          document.execCommand("copy");
          showCopied();
        } catch (_err) {}
        document.body.removeChild(ta);
      }
    });
  }

  document.addEventListener("DOMContentLoaded", function () {
    initTheme();
    initSearch();
    initTagFilter();
    initArticleFeatures();
  });
})();
