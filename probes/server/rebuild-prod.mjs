// 服务器侧：以 trim 后的 token 触发 prod 全量静态重建（避免 ssh 内联嵌套引号问题）。
import { readFile } from "node:fs/promises";
const token = (await readFile("/root/blog/token", "utf8")).trim();
const res = await fetch("http://127.0.0.1:3082/api/rebuild", {
  method: "POST",
  headers: { authorization: `Bearer ${token}` },
});
console.log(res.status, await res.text());
process.exit(res.ok ? 0 : 1);
