(function () {
  var IS_DEMO = window.__TYDORA_THEME_INSTANCE__
    ? window.__TYDORA_THEME_INSTANCE__ === "demo"
    : location.pathname.indexOf("/demo/") === 0;
  var THEME_KEY = IS_DEMO ? "tydora-demo-theme-v2" : "tydora-theme-v2";
  var SNAP_KEY = IS_DEMO ? "tydora-demo-theme-snapshot-blog" : "tydora-theme-snapshot-blog";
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
    var siteDef = window.__TYDORA_THEME_DEFAULTS__ || null;
    var fe = (siteDef && siteDef.frontend)
      || (pref && pref.frontend)
      || { lightThemeId: "white", darkThemeId: "black-yellow" };
    var scheme = pref && pref.frontendManualScheme === "light" ? "light" : "dark";
    themeId = scheme === "light" ? (fe.lightThemeId || "white") : (fe.darkThemeId || "black-yellow");

    var matched = null;
    var siteThemes = window.__TYDORA_THEMES__;
    if (Array.isArray(siteThemes)) {
      for (var j = 0; j < siteThemes.length; j++) {
        if (siteThemes[j] && siteThemes[j].id === themeId) {
          matched = siteThemes[j];
          break;
        }
      }
    }
    if (matched && matched.vars && typeof matched.vars === "object") {
      mode = matched.mode === "light" ? "light" : "dark";
      var mKeys = Object.keys(matched.vars);
      for (var k = 0; k < mKeys.length; k++) {
        root.style.setProperty(mKeys[k], String(matched.vars[mKeys[k]]));
      }
    } else {
      var snapRaw = localStorage.getItem(SNAP_KEY);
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
    }
  } catch (_e) {}

  root.dataset.theme = themeId;
  root.style.colorScheme = mode;
})();
