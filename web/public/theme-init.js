(function () {
  var IS_DEMO = location.pathname.indexOf("/demo/") === 0;
  var THEME_KEY = IS_DEMO ? "tydora-demo-theme-v2" : "tydora-theme-v2";
  var EDIT_SNAP_KEY = IS_DEMO ? "tydora-demo-theme-snapshot-edit" : "tydora-theme-snapshot-edit";
  var LIGHT_IDS = { white: 1, "paper-warm": 1, latte: 1, "sage-light": 1 };
  var root = document.documentElement;
  var themeId = "black-yellow";
  var mode = "dark";
  try {
    var pref = null;
    var rawV2 = localStorage.getItem(THEME_KEY);
    if (rawV2) {
      pref = JSON.parse(rawV2);
    }
    var wb = (pref && pref.workbench) || { lightThemeId: "white", darkThemeId: "black-yellow" };
    var scheme = pref && pref.workbenchManualScheme === "light" ? "light" : "dark";
    themeId = scheme === "light" ? (wb.lightThemeId || "white") : (wb.darkThemeId || "black-yellow");

    var snapRaw = localStorage.getItem(EDIT_SNAP_KEY);
    if (snapRaw) {
      var snap = JSON.parse(snapRaw);
      if (snap && snap.id === themeId && snap.vars && typeof snap.vars === "object") {
        mode = snap.mode === "light" ? "light" : "dark";
        var keys = Object.keys(snap.vars);
        for (var i = 0; i < keys.length; i++) {
          root.style.setProperty(keys[i], String(snap.vars[keys[i]]));
        }
      } else {
        mode = LIGHT_IDS[themeId] ? "light" : "dark";
      }
    } else {
      mode = LIGHT_IDS[themeId] ? "light" : "dark";
    }
  } catch (_e) {}

  root.dataset.theme = themeId;
  root.style.colorScheme = mode;
})();
