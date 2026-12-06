(function () {
  try {
    var t = localStorage.getItem("blog-theme") || "black-yellow";
    document.documentElement.dataset.theme = t;
    document.documentElement.style.colorScheme = t === "white" ? "light" : "dark";
  } catch (_e) {}
})();
