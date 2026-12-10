import { createRoot } from "react-dom/client";
import PaperReaderApp from "./PaperReaderApp";
import { installPaperAnchorBridge } from "./PaperAnchorNavigator";
import { parsePaperReaderManifest } from "./paperManifest";
import { installPaperWorkspace } from "./paperWorkspace";

const mount = document.getElementById("paper-reader-root");
const manifestElement = document.getElementById("paper-manifest");

if (mount && manifestElement) {
  try {
    const manifest = parsePaperReaderManifest(JSON.parse(manifestElement.textContent || ""));
    const workspace = mount.closest(".paper-workspace");
    if (!(workspace instanceof HTMLElement)) throw new Error("论文页面缺少阅读工作区");
    installPaperAnchorBridge(workspace, mount);
    installPaperWorkspace(workspace, manifest);
    createRoot(mount).render(<PaperReaderApp manifest={manifest} mountElement={mount} />);
    document.querySelector("[data-paper-reader-fallback]")?.remove();
  } catch (error) {
    const message = document.createElement("p");
    message.className = "paper-reader-config-error";
    message.setAttribute("role", "alert");
    message.textContent = `交互阅读器无法启动：${(error as Error).message}`;
    mount.replaceChildren(message);
  }
}
