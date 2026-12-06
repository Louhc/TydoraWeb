import { useCallback, useEffect, useState } from "react";
import {
  AUTH_EXPIRED_EVENT,
  IS_DEMO,
  clearStoredAuthToken,
  consumeLegacyAuthToken,
  notesApi,
  purgeLegacyClientKeys,
} from "../api/notesApi";

export type AuthPhase = "checking" | "unauthenticated" | "authenticated";

export interface UseAuthResult {
  phase: AuthPhase;
  authRequired: boolean;
  notice: string | null;
  verifying: boolean;
  loginError: string | null;
  submitToken: (token: string) => Promise<boolean>;
  logout: () => void;
  clearError: () => void;
}

/**
 * 工作台全屏鉴权状态机（HttpOnly 路径隔离会话 Cookie，前端不再向 localStorage 持久化明文密钥）：
 * - 首屏通过 `/api/auth/status` 静默校验当前 HttpOnly 会话 Cookie（若发现旧版 localStorage 密钥则自动迁移并清除）；
 * - 任意业务请求收到 401 时通过 `AUTH_EXPIRED_EVENT` 优雅退回全屏登录页；
 * - 登录提交通过 `POST /api/auth/login` 换取 `Path=/api` 的 `HttpOnly; SameSite=Strict` 会话 Cookie。
 */
export function useAuth(): UseAuthResult {
  const [phase, setPhase] = useState<AuthPhase>(IS_DEMO ? "authenticated" : "checking");
  const [authRequired, setAuthRequired] = useState<boolean>(!IS_DEMO);
  const [notice, setNotice] = useState<string | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);

  useEffect(() => {
    if (IS_DEMO) {
      purgeLegacyClientKeys();
      setAuthRequired(false);
      setPhase("authenticated");
      return;
    }

    const ac = new AbortController();
    let mounted = true;

    (async () => {
      try {
        const res = await notesApi.checkAuthStatus(undefined, ac.signal);
        if (!mounted) return;
        setAuthRequired(res.authRequired);
        if (!res.authRequired || res.authenticated) {
          clearStoredAuthToken();
          setPhase("authenticated");
          setNotice(null);
          return;
        }

        // 平滑迁移旧版 localStorage 明文密钥到 HttpOnly 会话 Cookie 并立即清除
        const legacy = consumeLegacyAuthToken();
        if (legacy) {
          const migrated = await notesApi.login(legacy, ac.signal);
          if (!mounted) return;
          if (!migrated.authRequired || migrated.authenticated) {
            setPhase("authenticated");
            setNotice(null);
            return;
          }
          setNotice("本地保存的密钥已失效或服务端已变更，请重新输入。");
        }
        setPhase("unauthenticated");
      } catch (e: unknown) {
        if (!mounted || (e as Error).name === "AbortError") return;
        setAuthRequired(true);
        setPhase("unauthenticated");
        setLoginError(`无法连接服务端：${(e as Error).message}`);
      }
    })();

    return () => {
      mounted = false;
      ac.abort();
    };
  }, []);

  useEffect(() => {
    const onExpired = () => {
      clearStoredAuthToken();
      setAuthRequired(true);
      setLoginError(null);
      setNotice("登录状态已失效，请重新验证管理密钥。");
      setPhase("unauthenticated");
    };
    window.addEventListener(AUTH_EXPIRED_EVENT, onExpired);
    return () => window.removeEventListener(AUTH_EXPIRED_EVENT, onExpired);
  }, []);

  const submitToken = useCallback(async (rawToken: string): Promise<boolean> => {
    const clean = rawToken.trim();
    if (!clean) {
      setLoginError("请输入管理密钥");
      return false;
    }

    setVerifying(true);
    setLoginError(null);
    try {
      const res = await notesApi.login(clean);
      setAuthRequired(res.authRequired);
      if (!res.authRequired || res.authenticated) {
        setNotice(null);
        setLoginError(null);
        setPhase("authenticated");
        return true;
      }
      setLoginError("密钥无效，请核对后重试");
      return false;
    } catch (e: unknown) {
      setLoginError(`验证失败：${(e as Error).message}`);
      return false;
    } finally {
      setVerifying(false);
    }
  }, []);

  const logout = useCallback(() => {
    void notesApi.logout();
    setLoginError(null);
    setNotice("已退出登录，如需继续编辑请重新输入密钥。");
    setPhase("unauthenticated");
  }, []);

  const clearError = useCallback(() => {
    setLoginError(null);
  }, []);

  return {
    phase,
    authRequired,
    notice,
    verifying,
    loginError,
    submitToken,
    logout,
    clearError,
  };
}
