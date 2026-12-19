(function () {
  var theme = "black-yellow";
  try {
    var raw = localStorage.getItem("tydora-web-theme");
    if (raw === "black-yellow" || raw === "dark" || raw === "white") theme = raw;
  } catch (_e) {}
  var root = document.documentElement;
  if (theme === "dark") {
    delete root.dataset.theme;
  } else {
    root.dataset.theme = theme;
  }
  root.style.colorScheme = theme === "white" ? "light" : "dark";
})();
