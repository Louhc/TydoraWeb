(function () {
  function initSlidesPage() {
    var container = document.querySelector("[data-slides-scroll]");
    if (!container) return;

    var shell = container.closest(".slides-shell");
    var frames = Array.prototype.slice.call(container.querySelectorAll(".slide-frame[data-slide-index]"));
    var play = document.querySelector("[data-slides-play]");
    var previous = document.querySelector("[data-slides-previous]");
    var next = document.querySelector("[data-slides-next]");
    var exit = document.querySelector("[data-slides-exit]");
    var presentationOnly = Array.prototype.slice.call(document.querySelectorAll(".slides-presentation-only"));
    var status = document.getElementById("slides-page-status");
    var progress = document.getElementById("slides-progress");
    var progressBar = document.getElementById("slides-progress-bar");
    var scrollLabel = container.getAttribute("aria-label") || "纵向滚动幻灯片";
    var raf = 0;
    var restoreRaf = 0;
    var currentIndex = -1;
    var presenting = false;
    var savedScrollTop = 0;
    var savedScrollLeft = 0;
    var bodyOverflow = "";
    var rootOverflow = "";
    var inertSiblings = [];
    var touchStart = null;
    var suppressClick = false;
    var suppressClickTimer = 0;

    function updateOverflowState() {
      frames.forEach(function (frame) {
        frame.classList.toggle("is-long", !frame.hidden && frame.offsetHeight > container.clientHeight + 2);
      });
    }

    function updateProgress() {
      var count = frames.length;
      var page = currentIndex >= 0 ? currentIndex + 1 : 0;
      if (status) status.textContent = String(page) + " / " + String(count);
      if (progress) {
        progress.setAttribute("aria-valuenow", String(page));
        progress.setAttribute("aria-valuetext", count ? "第 " + String(page) + " 页，共 " + String(count) + " 页" : "没有 Slide");
      }
      if (progressBar) progressBar.style.transform = "scaleX(" + String(count ? page / count : 0) + ")";
      if (previous) previous.disabled = !count || currentIndex <= 0;
      if (next) next.disabled = !count || currentIndex >= count - 1;
    }

    function setCurrent(nextIndex) {
      currentIndex = nextIndex;
      frames.forEach(function (frame, index) {
        var active = index === currentIndex;
        frame.hidden = presenting && !active;
        frame.classList.toggle("is-presentation-current", presenting && active);
        if (active) frame.setAttribute("aria-current", "true");
        else frame.removeAttribute("aria-current");
      });
      updateProgress();
    }

    function update() {
      raf = 0;
      if (presenting) return;
      if (!frames.length) {
        container.classList.remove("is-near-long");
        currentIndex = -1;
        updateProgress();
        return;
      }

      var viewport = container.getBoundingClientRect();
      var activationLine = viewport.top + viewport.height * 0.35;
      var nextIndex = 0;
      var nearLong = false;

      frames.forEach(function (frame, index) {
        var rect = frame.getBoundingClientRect();
        if (rect.top <= activationLine) nextIndex = index;
        if (frame.classList.contains("is-long") && rect.top < viewport.bottom && rect.bottom > viewport.top) {
          nearLong = true;
        }
      });
      if (container.scrollTop + container.clientHeight >= container.scrollHeight - 2) {
        nextIndex = frames.length - 1;
      }

      container.classList.toggle("is-near-long", nearLong);
      if (nextIndex !== currentIndex) setCurrent(nextIndex);
      else updateProgress();
    }

    function scheduleUpdate() {
      if (!raf) raf = window.requestAnimationFrame(update);
    }

    function handleResize() {
      updateOverflowState();
      scheduleUpdate();
    }

    function findClosestFrame() {
      var viewport = container.getBoundingClientRect();
      var center = viewport.top + viewport.height / 2;
      var closest = 0;
      var distance = Infinity;
      frames.forEach(function (frame, index) {
        var rect = frame.getBoundingClientRect();
        var nextDistance = Math.abs(rect.top + rect.height / 2 - center);
        if (nextDistance < distance) {
          distance = nextDistance;
          closest = index;
        }
      });
      return closest;
    }

    function setBackgroundInert(inert) {
      if (inert) {
        inertSiblings = Array.prototype.slice.call(document.body.children).filter(function (node) {
          return node !== shell;
        }).map(function (node) {
          var previousInert = node.inert;
          node.inert = true;
          return { node: node, inert: previousInert };
        });
      } else {
        inertSiblings.forEach(function (entry) {
          entry.node.inert = entry.inert;
        });
        inertSiblings = [];
      }
    }

    function openPresentation() {
      if (presenting || !frames.length || !shell) return;
      if (restoreRaf) window.cancelAnimationFrame(restoreRaf);
      restoreRaf = 0;
      savedScrollTop = container.scrollTop;
      savedScrollLeft = container.scrollLeft;
      var initialIndex = findClosestFrame();
      bodyOverflow = document.body.style.overflow;
      rootOverflow = document.documentElement.style.overflow;
      document.body.style.overflow = "hidden";
      document.documentElement.style.overflow = "hidden";
      setBackgroundInert(true);
      presenting = true;
      shell.classList.add("is-presenting");
      shell.setAttribute("role", "dialog");
      shell.setAttribute("aria-modal", "true");
      shell.setAttribute("aria-labelledby", "slides-title");
      container.setAttribute("aria-label", "当前演示幻灯片，使用方向键切换，Escape 退出");
      presentationOnly.forEach(function (node) { node.hidden = false; });
      if (play) play.setAttribute("aria-expanded", "true");
      setCurrent(initialIndex);
      container.scrollTop = 0;
      container.scrollLeft = 0;
      updateOverflowState();
      container.focus({ preventScroll: true });
    }

    function closePresentation(restoreFocus) {
      if (!presenting || !shell) return;
      presenting = false;
      touchStart = null;
      suppressClick = false;
      window.clearTimeout(suppressClickTimer);
      shell.classList.remove("is-presenting");
      shell.removeAttribute("role");
      shell.removeAttribute("aria-modal");
      shell.removeAttribute("aria-labelledby");
      container.setAttribute("aria-label", scrollLabel);
      presentationOnly.forEach(function (node) { node.hidden = true; });
      if (play) play.setAttribute("aria-expanded", "false");
      setBackgroundInert(false);
      document.body.style.overflow = bodyOverflow;
      document.documentElement.style.overflow = rootOverflow;
      setCurrent(currentIndex);
      container.scrollTop = savedScrollTop;
      container.scrollLeft = savedScrollLeft;
      updateOverflowState();
      currentIndex = -1;
      update();
      if (restoreFocus !== false && play) play.focus({ preventScroll: true });
      restoreRaf = window.requestAnimationFrame(function () {
        restoreRaf = 0;
        if (presenting) return;
        container.scrollTop = savedScrollTop;
        container.scrollLeft = savedScrollLeft;
        scheduleUpdate();
      });
    }

    function goTo(index) {
      if (!presenting || !frames.length) return;
      var nextIndex = Math.max(0, Math.min(frames.length - 1, index));
      if (nextIndex === currentIndex) return;
      setCurrent(nextIndex);
      container.scrollTop = 0;
      container.scrollLeft = 0;
      updateOverflowState();
    }

    function isInteractiveTarget(target) {
      if (!target || target === container) return false;
      var element = target.nodeType === 1 ? target : target.parentElement;
      if (!element || !element.closest) return false;
      return !!element.closest('input, textarea, select, button, a[href], summary, audio[controls], video[controls], [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="spinbutton"], [role="slider"]');
    }

    function getFocusable() {
      if (!shell) return [];
      return Array.prototype.slice.call(shell.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [contenteditable]:not([contenteditable="false"]), [tabindex]:not([tabindex="-1"])')).filter(function (node) {
        return !node.closest("[hidden]") && !node.closest("[inert]") && node.getClientRects().length > 0;
      });
    }

    function trapFocus(event) {
      var focusable = getFocusable();
      if (!focusable.length) {
        event.preventDefault();
        container.focus({ preventScroll: true });
        return;
      }
      var first = focusable[0];
      var last = focusable[focusable.length - 1];
      var active = document.activeElement;
      if (!shell.contains(active)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus({ preventScroll: true });
      } else if (event.shiftKey && active === first) {
        event.preventDefault();
        last.focus({ preventScroll: true });
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus({ preventScroll: true });
      }
    }

    function handleKeydown(event) {
      if (!presenting) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closePresentation(true);
        return;
      }
      if (event.key === "Tab") {
        trapFocus(event);
        if (event.defaultPrevented) event.stopPropagation();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && String(event.key).toLowerCase() === "k") {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (event.altKey || event.ctrlKey || event.metaKey || isInteractiveTarget(event.target)) return;
      var key = event.key;
      if (key === "ArrowRight" || key === "PageDown" || key === " " || key === "Spacebar" || event.code === "Space") {
        event.preventDefault();
        event.stopPropagation();
        goTo(currentIndex + 1);
      } else if (key === "ArrowLeft" || key === "PageUp") {
        event.preventDefault();
        event.stopPropagation();
        goTo(currentIndex - 1);
      } else if (key === "Home") {
        event.preventDefault();
        event.stopPropagation();
        goTo(0);
      } else if (key === "End") {
        event.preventDefault();
        event.stopPropagation();
        goTo(frames.length - 1);
      }
    }

    function isTouchExcluded(target) {
      var element = target && target.nodeType === 1 ? target : target && target.parentElement;
      if (!element || !element.closest) return false;
      return !!element.closest('input, textarea, select, button, [contenteditable]:not([contenteditable="false"]), .code-block, .table-scroll, .tydora-math-block');
    }

    function handleTouchStart(event) {
      if (!presenting || event.touches.length !== 1 || isTouchExcluded(event.target)) {
        touchStart = null;
        return;
      }
      var touch = event.touches[0];
      touchStart = { id: touch.identifier, x: touch.clientX, y: touch.clientY, time: Date.now(), horizontal: false };
    }

    function handleTouchMove(event) {
      if (!presenting || !touchStart) return;
      var touch = Array.prototype.slice.call(event.touches).find(function (item) { return item.identifier === touchStart.id; });
      if (!touch) return;
      var dx = touch.clientX - touchStart.x;
      var dy = touch.clientY - touchStart.y;
      if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy) * 1.2) touchStart.horizontal = true;
      if (Math.abs(dy) > Math.abs(dx)) touchStart.horizontal = false;
      if (touchStart.horizontal && event.cancelable) event.preventDefault();
    }

    function handleTouchEnd(event) {
      if (!presenting || !touchStart) return;
      var start = touchStart;
      var touch = Array.prototype.slice.call(event.changedTouches).find(function (item) { return item.identifier === start.id; });
      touchStart = null;
      if (!touch) return;
      var dx = touch.clientX - start.x;
      var dy = touch.clientY - start.y;
      if (!start.horizontal || Math.abs(dx) < 48 || Math.abs(dx) <= Math.abs(dy) * 1.2 || Date.now() - start.time > 1000) return;
      if (event.cancelable) event.preventDefault();
      suppressClick = true;
      window.clearTimeout(suppressClickTimer);
      suppressClickTimer = window.setTimeout(function () { suppressClick = false; }, 400);
      goTo(currentIndex + (dx < 0 ? 1 : -1));
    }

    container.addEventListener("scroll", scheduleUpdate, { passive: true });
    container.addEventListener("touchstart", handleTouchStart, { passive: true });
    container.addEventListener("touchmove", handleTouchMove, { passive: false });
    container.addEventListener("touchend", handleTouchEnd, { passive: false });
    container.addEventListener("touchcancel", function () { touchStart = null; }, { passive: true });
    container.addEventListener("click", function (event) {
      if (!suppressClick) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      suppressClick = false;
      window.clearTimeout(suppressClickTimer);
    }, true);
    document.addEventListener("keydown", handleKeydown, true);
    window.addEventListener("resize", handleResize);
    window.addEventListener("load", handleResize, { once: true });
    window.addEventListener("pagehide", function () { closePresentation(false); });
    if (play) play.addEventListener("click", openPresentation);
    if (previous) previous.addEventListener("click", function () { goTo(currentIndex - 1); });
    if (next) next.addEventListener("click", function () { goTo(currentIndex + 1); });
    if (exit) exit.addEventListener("click", function () { closePresentation(true); });
    if (window.ResizeObserver) {
      var observer = new ResizeObserver(handleResize);
      observer.observe(container);
      frames.forEach(function (frame) { observer.observe(frame); });
    }
    handleResize();
  }

  document.addEventListener("DOMContentLoaded", initSlidesPage);
})();
