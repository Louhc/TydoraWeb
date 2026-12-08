/**
 * 独立 Node.js 子进程崩溃工作脚本：
 * 在指定的文件夹重命名事务钩子处直接调用 process.exit(77)，
 * 彻底销毁内存状态与运行时 finally 块，用于验证真实进程崩溃后的启动恢复。
 */
import { createVaultStore } from "../../server/vault.mjs";

const payload = JSON.parse(process.argv[2] || "{}");
const { rootDir, staticDir, assetsDir, fromDir, toDir, crashHook, crashIndex } = payload;

const hooks = {};
if (crashHook) {
  hooks[crashHook] = async (ctx = {}) => {
    if (crashIndex === undefined || crashIndex === null || ctx.index === crashIndex) {
      // 模拟进程突然崩溃退出（不触发 try/catch 或 finally）
      process.exit(77);
    }
  };
}

const vault = await createVaultStore({
  rootDir,
  staticDir,
  assetsDir,
  hooks,
});

await vault.renameFolderBatch(fromDir, toDir);
process.exit(0);
