(function () {
  var UNLOCK_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 天免重复输入密码

  function storageKey() {
    return "tydora-blog-unlock:" + window.location.pathname;
  }

  function hexToBytes(hex) {
    var out = new Uint8Array(hex.length / 2);
    for (var i = 0; i < out.length; i++) {
      out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    }
    return out;
  }

  function base64ToBytes(b64) {
    var bin = window.atob(b64);
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function bytesToBase64(bytes) {
    var bin = "";
    for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return window.btoa(bin);
  }

  function readCachedKey(expectedSalt) {
    try {
      var raw = window.localStorage.getItem(storageKey());
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      if (!parsed || parsed.salt !== expectedSalt || typeof parsed.key !== "string" || typeof parsed.exp !== "number" || parsed.exp <= Date.now()) {
        window.localStorage.removeItem(storageKey());
        return null;
      }
      return parsed.key;
    } catch {
      return null;
    }
  }

  function writeCachedKey(salt, keyBase64) {
    try {
      window.localStorage.setItem(
        storageKey(),
        JSON.stringify({ salt: salt, key: keyBase64, exp: Date.now() + UNLOCK_TTL_MS }),
      );
    } catch {
      /* 隐私模式或存储受限时静默忽略 */
    }
  }

  function clearCachedKey() {
    try {
      window.localStorage.removeItem(storageKey());
    } catch {
      /* ignore */
    }
  }

  async function decryptWithAesKey(payload, aesKey) {
    var plainBuf = await window.crypto.subtle.decrypt(
      { name: "AES-GCM", iv: base64ToBytes(payload.iv) },
      aesKey,
      base64ToBytes(payload.ct),
    );
    return JSON.parse(new TextDecoder().decode(plainBuf));
  }

  async function deriveAndDecrypt(payload, password) {
    var subtle = window.crypto && window.crypto.subtle;
    if (!subtle) {
      throw new Error("当前浏览器环境不支持 WebCrypto 解密，请通过 HTTPS 访问。");
    }
    var enc = new TextEncoder();
    var baseKey = await subtle.importKey(
      "raw",
      enc.encode(password),
      "PBKDF2",
      false,
      ["deriveKey"],
    );
    var aesKey = await subtle.deriveKey(
      {
        name: "PBKDF2",
        salt: hexToBytes(payload.salt),
        iterations: payload.iterations,
        hash: "SHA-256",
      },
      baseKey,
      { name: "AES-GCM", length: 256 },
      true,
      ["decrypt"],
    );
    var decrypted = await decryptWithAesKey(payload, aesKey);
    try {
      var rawKey = new Uint8Array(await subtle.exportKey("raw", aesKey));
      writeCachedKey(payload.salt, bytesToBase64(rawKey));
    } catch {
      /* ignore */
    }
    return decrypted;
  }

  async function tryAutoDecrypt(payload) {
    var subtle = window.crypto && window.crypto.subtle;
    if (!subtle) return null;
    var cachedKeyB64 = readCachedKey(payload.salt);
    if (!cachedKeyB64) return null;
    try {
      var aesKey = await subtle.importKey(
        "raw",
        base64ToBytes(cachedKeyB64),
        { name: "AES-GCM", length: 256 },
        false,
        ["decrypt"],
      );
      return await decryptWithAesKey(payload, aesKey);
    } catch {
      clearCachedKey();
      return null;
    }
  }

  function applyDecrypted(decrypted, payload, container, gate, payloadEl) {
    if (decrypted.hasMath && payload.katexHref && !document.querySelector('link[href*="katex.min.css"]')) {
      var link = document.createElement("link");
      link.rel = "stylesheet";
      link.href = payload.katexHref;
      document.head.appendChild(link);
    }
    if (decrypted.title) {
      var titleEl = document.querySelector(".article-title");
      if (titleEl) titleEl.textContent = decrypted.title;
      document.title = decrypted.title + " · LOUHC's BLOG";
    }
    container.innerHTML = decrypted.bodyHtml || "";
    container.hidden = false;
    var relockBtn = document.querySelector("[data-encrypted-relock]");
    if (relockBtn) relockBtn.hidden = false;
    gate.remove();
    payloadEl.remove();
  }

  function initEncryptedGate() {
    var gate = document.querySelector("[data-encrypted-gate]");
    var payloadEl = document.getElementById("tydora-encrypted-payload");
    if (!gate || !payloadEl) return;

    var payload;
    try {
      payload = JSON.parse(payloadEl.textContent || "");
    } catch {
      return;
    }

    var form = gate.querySelector("[data-encrypted-form]");
    var input = gate.querySelector("[data-encrypted-input]");
    var button = gate.querySelector("[data-encrypted-submit]");
    var errorEl = gate.querySelector("[data-encrypted-error]");
    var container = document.querySelector("[data-encrypted-target]");
    var relockBtn = document.querySelector("[data-encrypted-relock]");
    if (!form || !input || !button || !container) return;

    if (relockBtn) {
      relockBtn.addEventListener("click", function () {
        clearCachedKey();
        var homeUrl = relockBtn.getAttribute("data-home-url") || "/";
        window.location.replace(homeUrl);
      });
    }

    // 30 天内已解锁过当前文章时自动本地解密，无需再次输入密码
    tryAutoDecrypt(payload).then(function (decrypted) {
      if (decrypted) applyDecrypted(decrypted, payload, container, gate, payloadEl);
    });

    form.addEventListener("submit", async function (event) {
      event.preventDefault();
      var password = input.value;
      if (!password) {
        if (errorEl) errorEl.textContent = "请输入密码";
        input.focus();
        return;
      }
      button.disabled = true;
      var origLabel = button.textContent;
      button.textContent = "解密中…";
      if (errorEl) errorEl.textContent = "";

      try {
        var decrypted = await deriveAndDecrypt(payload, password);
        applyDecrypted(decrypted, payload, container, gate, payloadEl);
      } catch (err) {
        if (errorEl) {
          errorEl.textContent =
            err && err.message && err.message.indexOf("WebCrypto") >= 0
              ? err.message
              : "密码错误，请重试";
        }
        input.select();
        input.focus();
      } finally {
        button.disabled = false;
        button.textContent = origLabel;
      }
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initEncryptedGate);
  } else {
    initEncryptedGate();
  }
})();
