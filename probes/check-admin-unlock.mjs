import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";

// 仅用于两个探针内部的临时实例与测试账号。
export async function checkAdminUnlock(evaluate, base, token, viaBanner = false) {
  assert.equal(await evaluate('document.querySelector("[data-unlock-submit]")?.disabled'), true);
  assert.equal(await evaluate('!!document.querySelector("[data-unlock-token-input]")'), false);
  assert.equal(await evaluate('!!document.querySelector("[data-banner-unlock]")'), false);
  const login = await evaluate(`fetch(${JSON.stringify(base + "/api/auth/login")}, {
    method: "POST", headers: {"content-type": "application/json"},
    body: JSON.stringify({token: ${JSON.stringify(token)}})
  }).then(res => res.json())`);
  assert.equal(login.isAdmin, true);
  await evaluate('window.dispatchEvent(new Event("focus"))');
  for (let i = 0; i < 50; i++) {
    if (await evaluate('document.querySelector("[data-unlock-submit]")?.disabled === false')) break;
    await sleep(100);
  }
  assert.equal(await evaluate('!!document.querySelector("[data-unlock-token-input]")'), false);
  assert.equal(await evaluate('document.querySelector("[data-banner-unlock]")?.textContent.trim()'), "解除只读");
  assert.equal(await evaluate('document.querySelector("[data-banner-unlock]").previousElementSibling.textContent.trim()'), "此文章已开启只读保护");
  if (viaBanner) {
    await evaluate('document.querySelector("#right-tab-toc").click()');
    await sleep(100);
    await evaluate('document.querySelector("[data-banner-unlock]").click()');
  } else {
    await evaluate('document.querySelector("[data-unlock-submit]").click()');
  }
  for (let i = 0; i < 50; i++) {
    if (await evaluate('!!document.querySelector(".ProseMirror[contenteditable=true]")')) {
      assert.equal(await evaluate('!!document.querySelector("[data-banner-unlock]")'), false);
      if (viaBanner) assert.equal(await evaluate('document.querySelector("#right-tab-toc").getAttribute("aria-selected")'), "true");
      return;
    }
    await sleep(100);
  }
  assert.fail("管理员切换只读开关后未恢复编辑");
}
