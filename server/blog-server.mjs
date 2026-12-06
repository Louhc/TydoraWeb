/**
 * 兼容 systemd `ExecStart=.../server/blog-server.mjs` 的薄入口，实际实现见 `server/index.mjs`。
 */
import { startBlogServer } from "./index.mjs";

startBlogServer().catch((err) => {
  console.error("[fatal]", err);
  process.exit(1);
});
