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
    var helpButton = document.querySelector("[data-slides-help-button]");
    var helpPanel = document.querySelector("[data-slides-help]");
    var helpClose = document.querySelector("[data-slides-help-close]");
    var helpScroll = document.querySelector("[data-slides-help-scroll]");
    var helpPresentation = document.querySelector("[data-slides-help-presentation]");
    var fullscreenButton = document.querySelector("[data-slides-fullscreen]");
    var fullscreenStatus = document.getElementById("slides-fullscreen-status");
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
    var scrollTarget = null;
    var wheelLockedUntil = 0;
    var helpOpen = false;
    var helpReturnFocus = null;
    var fullscreenPending = null;
    var fullscreenHint = "";

    function updateSlideContrast() {
      frames.forEach(function (frame) {
        var slide = frame.querySelector(".slide");
        if (!slide || slide.classList.contains("slide-has-image")) return;
        var channels = window.getComputedStyle(slide).backgroundColor.match(/[\d.]+/g);
        var dark = false;
        if (channels && channels.length >= 3 && (channels.length < 4 || Number(channels[3]) > 0)) {
          var linear = channels.slice(0, 3).map(function (channel) {
            var value = Number(channel) / 255;
            return value <= 0.04045 ? value / 12.92 : Math.pow((value + 0.055) / 1.055, 2.4);
          });
          var luminance = linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722;
          dark = luminance <= 0.18;
        }
        slide.classList.toggle("slide-has-dark-background", dark);
      });
    }

    function updateOverflowState() {
      frames.forEach(function (frame) {
        frame.classList.toggle("is-long", !frame.hidden && frame.offsetHeight > container.clientHeight + 2);
      });
    }

    function updateProgress() {
      var count = frames.length;
      var page = currentIndex >= 0 ? currentIndex + 1 : 0;
      var ratio = count > 1 && currentIndex > 0 ? currentIndex / (count - 1) : 0;
      if (status) status.textContent = String(page) + " / " + String(count);
      if (progress) {
        progress.setAttribute("aria-valuenow", String(Math.round(ratio * 100)));
        progress.setAttribute("aria-valuetext", count ? "第 " + String(page) + " 页，共 " + String(count) + " 页" : "没有 Slide");
      }
      if (progressBar) progressBar.style.transform = "scaleX(" + String(ratio) + ")";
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
      if (scrollTarget) {
        if (Math.abs(container.scrollTop - scrollTarget.top) > 2) {
          updateProgress();
          return;
        }
        scrollTarget = null;
      }
      if (nextIndex !== currentIndex) setCurrent(nextIndex);
      else updateProgress();
    }

    function scheduleUpdate() {
      if (!raf) raf = window.requestAnimationFrame(update);
    }

    function handleResize() {
      scrollTarget = null;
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

    function updateHelpMode() {
      if (helpScroll) helpScroll.hidden = presenting;
      if (helpPresentation) helpPresentation.hidden = !presenting;
    }

    function updateControlLabels() {
      if (previous) previous.title = "上一页 (ArrowLeft / ArrowUp / PageUp / Shift+Space / P)";
      if (next) next.title = "下一页 (ArrowRight / ArrowDown / PageDown / Space / N)";
      updateHelpMode();
    }

    function openHelp() {
      if (helpOpen || !helpPanel) return;
      helpReturnFocus = document.activeElement;
      helpOpen = true;
      helpPanel.hidden = false;
      if (helpButton) helpButton.setAttribute("aria-expanded", "true");
      updateHelpMode();
      (helpClose || helpPanel).focus({ preventScroll: true });
    }

    function closeHelp(restoreFocus) {
      if (!helpOpen || !helpPanel) return;
      helpOpen = false;
      helpPanel.hidden = true;
      if (helpButton) helpButton.setAttribute("aria-expanded", "false");
      var target = helpReturnFocus;
      helpReturnFocus = null;
      if (restoreFocus === false) return;
      if (target && target.isConnected && typeof target.focus === "function" && !target.closest("[hidden]") && target.getClientRects().length) {
        target.focus({ preventScroll: true });
      } else if (helpButton && !helpButton.disabled) {
        helpButton.focus({ preventScroll: true });
      }
    }

    function toggleHelp() {
      if (helpOpen) closeHelp(true);
      else openHelp();
    }

    function handleHelpPointerDown(event) {
      if (!helpOpen) return;
      var element = getTargetElement(event.target);
      if (helpPanel.contains(element) || (helpButton && helpButton.contains(element))) return;
      if (presenting) {
        suppressClick = true;
        window.clearTimeout(suppressClickTimer);
        suppressClickTimer = window.setTimeout(function () { suppressClick = false; }, 400);
      }
      closeHelp(true);
    }

    function isNativeFullscreen() {
      return !!shell && document.fullscreenElement === shell;
    }

    function supportsNativeFullscreen() {
      return !!shell && typeof shell.requestFullscreen === "function" && typeof document.exitFullscreen === "function";
    }

    function announceFullscreen(message) {
      if (fullscreenStatus) fullscreenStatus.textContent = message;
    }

    function updateFullscreenState() {
      var active = isNativeFullscreen();
      var supported = supportsNativeFullscreen();
      if (shell) shell.classList.toggle("is-native-fullscreen", active);
      if (!fullscreenButton) return;
      fullscreenButton.disabled = !supported;
      fullscreenButton.setAttribute("aria-pressed", String(active));
      fullscreenButton.setAttribute("aria-label", active ? "退出原生全屏" : "进入原生全屏");
      fullscreenButton.title = !supported
        ? "当前浏览器不支持原生全屏，继续使用覆盖播放"
        : active
          ? "退出原生全屏 (F / Escape)"
          : fullscreenHint || "进入原生全屏 (F)";
    }

    function fullscreenFailure(message) {
      fullscreenPending = null;
      fullscreenHint = "原生全屏不可用，按 F 可重试；当前覆盖播放不受影响";
      announceFullscreen(message);
      updateFullscreenState();
      return false;
    }

    function runFullscreenAction(action, failureMessage) {
      if (fullscreenPending) return fullscreenPending;
      try {
        fullscreenPending = Promise.resolve(action()).then(function () {
          fullscreenPending = null;
          fullscreenHint = "";
          updateFullscreenState();
          return true;
        }, function () {
          return fullscreenFailure(failureMessage);
        });
      } catch (error) {
        return Promise.resolve(fullscreenFailure(failureMessage));
      }
      return fullscreenPending;
    }

    function requestNativeFullscreen() {
      if (!presenting || !shell) return Promise.resolve(false);
      if (isNativeFullscreen()) return Promise.resolve(true);
      if (!supportsNativeFullscreen()) {
        fullscreenHint = "当前浏览器不支持原生全屏，继续使用覆盖播放";
        announceFullscreen(fullscreenHint);
        updateFullscreenState();
        return Promise.resolve(false);
      }
      if (fullscreenPending) {
        return fullscreenPending.then(function () { return requestNativeFullscreen(); });
      }
      return runFullscreenAction(function () {
        return shell.requestFullscreen();
      }, "原生全屏请求失败，已保留覆盖播放模式。").then(function (entered) {
        if (!presenting && isNativeFullscreen()) return exitNativeFullscreen();
        return entered;
      });
    }

    function exitNativeFullscreen() {
      if (fullscreenPending) {
        return fullscreenPending.then(function () { return exitNativeFullscreen(); });
      }
      if (!isNativeFullscreen()) {
        updateFullscreenState();
        return Promise.resolve(false);
      }
      if (typeof document.exitFullscreen !== "function") {
        return Promise.resolve(fullscreenFailure("浏览器无法退出原生全屏，覆盖播放仍可使用。"));
      }
      return runFullscreenAction(function () {
        return document.exitFullscreen();
      }, "退出原生全屏失败，请使用浏览器退出全屏操作。");
    }

    function toggleFullscreen() {
      if (fullscreenPending) {
        return fullscreenPending.then(function () {
          if (!presenting) return false;
          return isNativeFullscreen() ? exitNativeFullscreen() : requestNativeFullscreen();
        });
      }
      return isNativeFullscreen() ? exitNativeFullscreen() : requestNativeFullscreen();
    }

    function openPresentation(enterNativeFullscreen) {
      if (presenting || !frames.length || !shell) return;
      closeHelp(false);
      scrollTarget = null;
      fullscreenHint = "";
      if (restoreRaf) window.cancelAnimationFrame(restoreRaf);
      restoreRaf = 0;
      savedScrollTop = container.scrollTop;
      savedScrollLeft = container.scrollLeft;
      var initialIndex = currentIndex >= 0 ? currentIndex : findClosestFrame();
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
      container.setAttribute("aria-label", "当前演示幻灯片，方向键、滚轮或单击切换，F 全屏，? 快捷键帮助，Escape 退出");
      presentationOnly.forEach(function (node) { node.hidden = false; });
      if (play) play.setAttribute("aria-expanded", "true");
      updateControlLabels();
      setCurrent(initialIndex);
      container.scrollTop = 0;
      container.scrollLeft = 0;
      updateOverflowState();
      updateFullscreenState();
      container.focus({ preventScroll: true });
      if (enterNativeFullscreen) requestNativeFullscreen();
    }

    function closePresentation(restoreFocus) {
      if (!presenting || !shell) return;
      presenting = false;
      closeHelp(false);
      var fullscreenExit = exitNativeFullscreen();
      scrollTarget = null;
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
      updateControlLabels();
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
      fullscreenExit.then(function () {
        if (!presenting) scheduleUpdate();
      });
    }

    function scrollToSlide(index) {
      if (!frames.length) return;
      var nextIndex = Math.max(0, Math.min(frames.length - 1, index));
      var frame = frames[nextIndex];
      var top = Math.max(0, frame.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop);
      var behavior = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
      scrollTarget = behavior === "smooth" ? { index: nextIndex, top: top } : null;
      setCurrent(nextIndex);
      container.scrollTo({ top: top, behavior: behavior });
      if (behavior !== "smooth") update();
    }

    function goToSlide(index) {
      if (!frames.length) return;
      if (!presenting) {
        scrollToSlide(index);
        return;
      }
      scrollTarget = null;
      var nextIndex = Math.max(0, Math.min(frames.length - 1, index));
      if (nextIndex === currentIndex) return;
      setCurrent(nextIndex);
      container.scrollTop = 0;
      container.scrollLeft = 0;
      updateOverflowState();
    }

    function nextSlide() {
      goToSlide(currentIndex + 1);
    }

    function previousSlide() {
      goToSlide(currentIndex - 1);
    }

    function goToFirstSlide() {
      goToSlide(0);
    }

    function goToLastSlide() {
      goToSlide(frames.length - 1);
    }

    function cancelScrollTarget() {
      if (!presenting) {
        scrollTarget = null;
        scheduleUpdate();
      }
    }

    function handleWheel(event) {
      if (!presenting) {
        cancelScrollTarget();
        return;
      }
      if (isInternalScrollTarget(event.target)) return;
      if (event.cancelable) event.preventDefault();
      var now = Date.now();
      if (helpOpen || !event.deltaY || now < wheelLockedUntil) return;
      wheelLockedUntil = now + 350;
      if (event.deltaY > 0) nextSlide();
      else previousSlide();
    }

    function handlePresentationClick(event) {
      if (!presenting || helpOpen || event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || isClickExcludedTarget(event.target)) return;
      var selection = window.getSelection();
      if (selection && !selection.isCollapsed) return;
      var rect = container.getBoundingClientRect();
      if (event.clientX < rect.left + rect.width / 2) previousSlide();
      else nextSlide();
    }

    function getTargetElement(target) {
      if (!target || target === container) return null;
      var element = target.nodeType === 1 ? target : target.parentElement;
      return element && element.closest ? element : null;
    }

    function isTextEntryTarget(target) {
      var element = getTargetElement(target);
      return !!element && !!element.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="spinbutton"], [role="slider"]');
    }

    function isInternalScrollTarget(target) {
      var element = getTargetElement(target);
      return !!element && !!element.closest('.code-block, .table-scroll, .tydora-math-block, .tydora-math-scroll, pre');
    }

    function isNavigationButtonTarget(target) {
      var element = getTargetElement(target);
      return !!element && !!element.closest('[data-slides-previous], [data-slides-next]');
    }

    function isButtonTarget(target) {
      var element = getTargetElement(target);
      return !!element && !!element.closest('button, [role="button"]');
    }

    function isInteractiveControlTarget(target) {
      var element = getTargetElement(target);
      return !!element && !!element.closest('button, a[href], summary, audio[controls], video[controls], [role="button"], [role="link"], [role="menuitem"], [role="option"], [role="tab"]');
    }

    function isInteractiveTarget(target) {
      if (isTextEntryTarget(target) || isInternalScrollTarget(target)) return true;
      if (isNavigationButtonTarget(target)) return false;
      return isInteractiveControlTarget(target);
    }

    function isClickExcludedTarget(target) {
      return isTextEntryTarget(target) || isInteractiveControlTarget(target);
    }

    function getFocusable(root) {
      if (!root) return [];
      return Array.prototype.slice.call(root.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [contenteditable]:not([contenteditable="false"]), [tabindex]:not([tabindex="-1"])')).filter(function (node) {
        return !node.closest("[hidden]") && !node.closest("[inert]") && node.getClientRects().length > 0;
      });
    }

    function trapFocus(event) {
      var root = helpOpen ? helpPanel : shell;
      var focusable = getFocusable(root);
      if (!focusable.length) {
        event.preventDefault();
        (helpOpen ? helpPanel : container).focus({ preventScroll: true });
        return;
      }
      var first = focusable[0];
      var last = focusable[focusable.length - 1];
      var active = document.activeElement;
      if (!root.contains(active)) {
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

    function isSpaceKey(event) {
      return event.key === " " || event.key === "Spacebar" || event.code === "Space";
    }

    function navigateWithKey(event, action) {
      event.preventDefault();
      event.stopPropagation();
      action();
    }

    function handleKeydown(event) {
      var key = event.key;
      if (key === "Escape") {
        if (helpOpen) {
          navigateWithKey(event, function () { closeHelp(true); });
        } else if (presenting && isNativeFullscreen()) {
          event.preventDefault();
          event.stopPropagation();
          exitNativeFullscreen().then(function () {
            if (presenting) container.focus({ preventScroll: true });
          });
        } else if (presenting) {
          navigateWithKey(event, function () { closePresentation(true); });
        }
        return;
      }
      if (key === "Tab" && (presenting || helpOpen)) {
        trapFocus(event);
        if (event.defaultPrevented) event.stopPropagation();
        return;
      }
      if (helpOpen) {
        if (key === "?" && !event.altKey && !event.ctrlKey && !event.metaKey) {
          navigateWithKey(event, function () { closeHelp(true); });
        }
        return;
      }
      if (presenting && (event.ctrlKey || event.metaKey) && String(key).toLowerCase() === "k") {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (event.altKey || event.ctrlKey || event.metaKey || isTextEntryTarget(event.target)) return;
      var letter = String(key).toLowerCase();
      if (key === "?") {
        navigateWithKey(event, toggleHelp);
        return;
      }
      if (letter === "f") {
        event.preventDefault();
        event.stopPropagation();
        if (presenting) toggleFullscreen();
        else openPresentation(true);
        return;
      }
      if (isSpaceKey(event) && isButtonTarget(event.target)) return;
      if (isInteractiveTarget(event.target)) return;
      var space = isSpaceKey(event);
      if (key === "ArrowRight" || key === "ArrowDown" || key === "PageDown" || (space && !event.shiftKey) || letter === "n") {
        navigateWithKey(event, nextSlide);
      } else if (key === "ArrowLeft" || key === "ArrowUp" || key === "PageUp" || (space && event.shiftKey) || letter === "p") {
        navigateWithKey(event, previousSlide);
      } else if (key === "Home") {
        navigateWithKey(event, goToFirstSlide);
      } else if (key === "End") {
        navigateWithKey(event, goToLastSlide);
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
      if (dx < 0) nextSlide();
      else previousSlide();
    }

    container.addEventListener("scroll", scheduleUpdate, { passive: true });
    container.addEventListener("wheel", handleWheel, { passive: false });
    container.addEventListener("pointerdown", cancelScrollTarget, { passive: true });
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
    container.addEventListener("click", handlePresentationClick);
    document.addEventListener("keydown", handleKeydown, true);
    document.addEventListener("pointerdown", handleHelpPointerDown, true);
    document.addEventListener("fullscreenchange", updateFullscreenState);
    window.addEventListener("resize", handleResize);
    window.addEventListener("load", handleResize, { once: true });
    window.addEventListener("pagehide", function () { closePresentation(false); });
    if (play) play.addEventListener("click", function () { openPresentation(false); });
    if (previous) previous.addEventListener("click", previousSlide);
    if (next) next.addEventListener("click", nextSlide);
    if (exit) exit.addEventListener("click", function () { closePresentation(true); });
    if (helpButton) helpButton.addEventListener("click", toggleHelp);
    if (helpClose) helpClose.addEventListener("click", function () { closeHelp(true); });
    if (fullscreenButton) fullscreenButton.addEventListener("click", toggleFullscreen);
    if (window.ResizeObserver) {
      var observer = new ResizeObserver(handleResize);
      observer.observe(container);
      frames.forEach(function (frame) { observer.observe(frame); });
    }
    if (window.MutationObserver) {
      var themeObserver = new MutationObserver(updateSlideContrast);
      themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    }
    updateControlLabels();
    updateFullscreenState();
    updateSlideContrast();
    updateOverflowState();
    update();
  }

  document.addEventListener("DOMContentLoaded", initSlidesPage);
})();
