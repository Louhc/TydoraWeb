// Literal source keeps the script independent of bundler helpers and document content.
export const player = `(() => {
  "use strict";
  const [view, controls] = document.body.children;
  const deck = view.firstElementChild;
  const pages = deck.children;
  const [prev, count, next] = controls.children;
  let index = 0;
  function show(i) {
    if (i < 0 || i >= pages.length) return;
    pages[index].hidden = true;
    index = i;
    pages[index].hidden = false;
    prev.disabled = i === 0;
    next.disabled = i === pages.length - 1;
    count.textContent = (i + 1) + " / " + pages.length;
    view.scrollTo(0, 0);
  }
  function fit() {
    deck.style.zoom = Math.min(view.clientWidth / 1120, view.clientHeight / 630);
  }
  for (const page of pages) page.hidden = true;
  show(0);
  fit();
  new ResizeObserver(fit).observe(view);
  prev.onclick = () => show(index - 1);
  next.onclick = () => show(index + 1);
  document.addEventListener("keydown", event => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    if (!event.repeat) show(index + (event.key === "ArrowLeft" ? -1 : 1));
  });
})();`;
