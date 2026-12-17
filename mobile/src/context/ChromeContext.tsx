import React, { createContext, useCallback, useContext, useMemo, useState } from 'react';
import { StatusBar, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Colors } from '../constants/theme';
import { dirIcon, useDirStyles } from '../services/i18n';

// App-shell chrome. Overlay screens used to each render their own header +
// BottomNav INSIDE the slide-animated layer, so the bars visibly moved on
// every navigation. Now index.tsx renders ONE AppHeader + ONE AppBottomNav
// outside the animated layer — they never move; only the screen body slides.
// A screen publishes its header through useAppChrome().setHeader(...) — the
// bar's text/actions swap instantly while position stays fixed.
export interface ChromeConfig {
  title: string;
  sub?: string;
  right?: React.ReactNode;
  /** Back-arrow target — screens with internal pages pass their own step-back. */
  onBack?: () => void;
}

interface ChromeContextValue {
  setHeader: (cfg: ChromeConfig | null) => void;
}

const ChromeContext = createContext<ChromeContextValue>({ setHeader: () => {} });

export const ChromeProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [cfg, setCfg] = useState<ChromeConfig | null>(null);
  const setHeader = useCallback((next: ChromeConfig | null) => setCfg(next), []);
  const value = useMemo(() => ({ setHeader }), [setHeader]);
  return (
    <ChromeContext.Provider value={value}>
      {children}
      <AppHeader cfg={cfg} />
    </ChromeContext.Provider>
  );
};

export const useAppChrome = () => useContext(ChromeContext);

const AppHeader: React.FC<{ cfg: ChromeConfig | null }> = ({ cfg }) => {
  const styles = useDirStyles(baseStyles);
  const insets = useSafeAreaInsets();
  if (!cfg) return null;
  return (
    <View style={[styles.bar, { paddingTop: Math.max(insets.top + 6, 16) }]} pointerEvents="box-none">
      <StatusBar barStyle="light-content" />
      {cfg.onBack ? (
        <TouchableOpacity onPress={cfg.onBack} style={styles.backBtn} hitSlop={8}>
          <Ionicons name={dirIcon('arrow-forward', 'arrow-back')} size={24} color="#FFFFFF" />
        </TouchableOpacity>
      ) : null}
      <View style={styles.titleWrap}>
        <Text style={styles.title} numberOfLines={1}>{cfg.title}</Text>
        {cfg.sub ? <Text style={styles.sub} numberOfLines={1}>{cfg.sub}</Text> : null}
      </View>
      {cfg.right ?? <View style={styles.backBtn} />}
    </View>
  );
};

const baseStyles = StyleSheet.create({
  bar: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    flexDirection: 'row-reverse',
    alignItems: 'center',
    backgroundColor: Colors.headerBg,
    paddingBottom: 12,
    paddingHorizontal: 10,
    gap: 10,
    zIndex: 20,
    elevation: 20,
  },
  backBtn: {
    width: 32,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center',
  },
  titleWrap: {
    flex: 1,
    alignItems: 'flex-end',
  },
  title: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '800',
    textAlign: 'right',
  },
  sub: {
    color: 'rgba(255,255,255,0.72)',
    fontSize: 11,
    textAlign: 'right',
    marginTop: 1,
  },
});
