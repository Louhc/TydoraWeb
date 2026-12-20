(function () {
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

  async function decryptPayload(payload, password) {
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
      false,
      ["decrypt"],
    );
    var plainBuf = await subtle.decrypt(
      { name: "AES-GCM", iv: base64ToBytes(payload.iv) },
      aesKey,
      base64ToBytes(payload.ct),
    );
    return JSON.parse(new TextDecoder().decode(plainBuf));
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
    if (!form || !input || !button || !container) return;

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
        var decrypted = await decryptPayload(payload, password);
        if (decrypted.hasMath && payload.katexHref && !document.querySelector('link[href*="katex.min.css"]')) {
          var link = document.createElement("link");
          link.rel = "stylesheet";
          link.href = payload.katexHref;
          document.head.appendChild(link);
        }
        container.innerHTML = decrypted.bodyHtml || "";
        container.hidden = false;
        gate.remove();
        payloadEl.remove();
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
