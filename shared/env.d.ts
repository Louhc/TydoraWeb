declare const __TYDORA_BUILD_ID__: string;

declare module "katex" {
  export interface KatexOptions {
    displayMode?: boolean;
    throwOnError?: boolean;
    errorColor?: string;
    strict?: boolean | "ignore" | "warn" | "error";
    trust?: boolean;
    macros?: Record<string, string>;
  }
  const katex: {
    renderToString(tex: string, options?: KatexOptions): string;
  };
  export default katex;
}
