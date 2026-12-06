import { useCallback, useEffect, useState } from "react";
import {
  AUTH_EXPIRED_EVENT,
  IS_DEMO,
  clearStoredAuthToken,
  getStoredAuthToken,
  notesApi,
  setStoredAuthToken,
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
 * 工作台全屏鉴权状态机：
 * - 首屏通过 `/api/auth/status` 静默校验本地 token（或识别 `NO_AUTH` 环境）；
 * - 任意业务请求收到 401 时通过 `AUTH_EXPIRED_EVENT` 优雅退回全屏登录页；
 * - 登录提交先经服务端实时校验，通过后才持久化 token 并进入写作工作台。
 */
export function useAuth(): UseAuthResult {
  const [phase, setPhase] = useState<AuthPhase>(IS_DEMO ? "authenticated" : "checking");
  const [authRequired, setAuthRequired] = useState<boolean>(!IS_DEMO);
  const [notice, setNotice] = useState<string | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);

  useEffect(() => {
    if (IS_DEMO) {
      setAuthRequired(false);
      setPhase("authenticated");
      return;
    }

    const ac = new AbortController();
    let mounted = true;
    const stored = getStoredAuthToken();

    notesApi
      .checkAuthStatus(stored, ac.signal)
      .then((res) => {
        if (!mounted) return;
        setAuthRequired(res.authRequired);
        if (!res.authRequired || res.authenticated) {
          setPhase("authenticated");
          setNotice(null);
        } else {
          if (stored) {
            clearStoredAuthToken();
            setNotice("本地保存的密钥已失效或服务端已变更，请重新输入。");
          }
          setPhase("unauthenticated");
        }
      })
      .catch((e: unknown) => {
        if (!mounted || (e as Error).name === "AbortError") return;
        // 网络/服务端异常时退回登录页并显示原因，避免卡死在白屏
        setAuthRequired(true);
        setPhase("unauthenticated");
        setLoginError(`无法连接服务端：${(e as Error).message}`);
      });

    return () => {
      mounted = false;
      ac.abort();
    };
  }, []);

  // 任意业务接口返回 401 时优雅退回登录页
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
      const res = await notesApi.checkAuthStatus(clean);
      setAuthRequired(res.authRequired);
      if (!res.authRequired || res.authenticated) {
        if (res.authRequired) {
          setStoredAuthToken(clean);
        }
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
    clearStoredAuthToken();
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
