// Separate worker keeps cross-origin fetch out of the editor's connect-src policy.
self.onmessage = async ({ data }) => {
  try {
    const url = new URL(data);
    if (url.origin === location.origin || !/^https?:$/.test(url.protocol) || url.username || url.password) throw Error();
    const response = await fetch(url, { credentials: "omit", mode: "cors", redirect: "error",
      referrerPolicy: "no-referrer", cache: "no-store" });
    if (!response.ok || response.type !== "cors" || response.redirected) throw Error();
    self.postMessage(await response.blob());
  } catch { self.postMessage(null); }
};
