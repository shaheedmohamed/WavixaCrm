import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import * as Application from 'expo-application';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { authService } from '../services/authService';
import { unregisterPushToken } from '../services/notifications';
import { setCallPushUserId } from '../services/callPush';
import { User } from '../types/crm';
import { t } from '../services/i18n';

interface AuthContextType {
  user: User | null;
  token: string | null;
  isLoading: boolean;
  login: (email: string, pass: string) => Promise<{ success: boolean; message?: string }>;
  logout: () => Promise<void>;
  refreshUser: () => Promise<void>;
  isAgent: boolean;
  isOwner: boolean;
  isAdmin: boolean;
}

const AuthContext = createContext<AuthContextType>({} as AuthContextType);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);

  useEffect(() => {
    const initAuth = async () => {
      try {
        // One-shot forced re-login — baked into THIS build (vc 43) only.
        // Anyone installing v43 gets their stored session dropped once and
        // signs in fresh; the stamp makes it single-shot, and the
        // versionCode check means later APKs never re-trigger the wipe.
        const RELOGIN_BUILD = '43';
        if (Application.nativeBuildVersion === RELOGIN_BUILD) {
          const stamp = `relogin_done_v${RELOGIN_BUILD}`;
          const done = await AsyncStorage.getItem(stamp).catch(() => null);
          if (!done) {
            await unregisterPushToken().catch(() => {});
            await authService.logout().catch(() => {});
            await AsyncStorage.setItem(stamp, '1').catch(() => {});
          }
        }

        const storedToken = await authService.getStoredToken();
        const storedUser = await authService.getStoredUser();

        if (storedToken && storedUser) {
          setToken(storedToken);
          setUser(storedUser);

          // Refresh user profile in background
          authService.getMe().then((res) => {
            if (res.success && res.user) {
              setUser(res.user);
            }
          }).catch(() => {});
        }
      } catch (err) {
        console.error('Failed to restore auth session:', err);
      } finally {
        setIsLoading(false);
      }
    };

    initAuth();
  }, []);

  const login = useCallback(async (email: string, pass: string) => {
    try {
      const res = await authService.login(email, pass);
      if (res.success && res.token && res.user) {
        setToken(res.token);
        setUser(res.user);
        return { success: true };
      }
      return { success: false, message: res.message || t('بيانات الدخول غير صحيحة') };
    } catch (err: any) {
      console.error(
        'Login request failed:',
        err.code,
        err.message,
        'status:', err.response?.status,
        'url:', err.config?.baseURL + err.config?.url
      );
      const msg = err.response?.data?.message || t('تعذر الاتصال بالخادم، يرجى المحاولة لاحقاً');
      return { success: false, message: msg };
    }
  }, []);

  const logout = useCallback(async () => {
    try {
      // Detach the device token BEFORE the API token is dropped — after
      // this the backend has no route left to push to this install.
      await unregisterPushToken();
      await authService.logout();
    } finally {
      setUser(null);
      setToken(null);
    }
  }, []);

  const refreshUser = useCallback(async () => {
    try {
      const res = await authService.getMe();
      if (res.success && res.user) {
        setUser(res.user);
      }
    } catch (err) {
      console.error('Failed to refresh user:', err);
    }
  }, []);

  const isAgent = user?.crm_role === 'agent';
  const isOwner = user?.crm_role === 'owner';
  const isAdmin = user?.crm_role === 'admin';

  // Push notifications carry the target account id — a shared device token
  // from a previous login gets its pushes dropped here instead of shown.
  useEffect(() => {
    setCallPushUserId(user?.id ?? null);
  }, [user]);

  const value = useMemo(
    () => ({
      user,
      token,
      isLoading,
      login,
      logout,
      refreshUser,
      isAgent,
      isOwner,
      isAdmin,
    }),
    [user, token, isLoading, login, logout, refreshUser, isAgent, isOwner, isAdmin]
  );

  return (
    <AuthContext.Provider value={value}>
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => useContext(AuthContext);
