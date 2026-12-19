import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  RefreshControl,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useDarkMode } from '../hooks/useDarkMode';
import { useAppChrome } from '../context/ChromeContext';
import { apiClient } from '../services/api';
import { callService } from '../services/callService';
import { fetchConversationById } from '../services/pushNav';
import { realtime } from '../services/realtime';
import { ChatAvatar } from '../components/ChatAvatar';
import { Colors, ChatDark } from '../constants/theme';
import { Conversation } from '../types/crm';
import { t, useDirStyles } from '../services/i18n';

interface CallLogEntry {
  id: number;
  peer: string;
  direction: 'incoming' | 'outgoing';
  answered: boolean;
  missed: boolean;
  duration: number;
  video: boolean;
  answered_elsewhere?: boolean;
  at: string | null;
  conversation_id: number | null;
  contact_name?: string | null;
  contact_phone?: string | null;
  contact_avatar?: string | null;
  session_id: number;
  body: string;
}

interface CallsScreenProps {
  onBack: () => void;
  onOpenConversation: (conversation: Conversation) => void;
}

const fmtDur = (sec: number): string => {
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, '0')}`;
};

const dayLabel = (iso: string | null): string => {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    const now = new Date();
    const startOf = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const diff = Math.round((startOf(now) - startOf(d)) / 86400000);
    if (diff === 0) return t('اليوم');
    if (diff === 1) return t('أمس');
    const y = d.getFullYear();
    const mo = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${dd}/${mo}/${y}`;
  } catch {
    return '';
  }
};

const timeLabel = (iso: string | null): string => {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    let h = d.getHours();
    const m = String(d.getMinutes()).padStart(2, '0');
    const ampm = h >= 12 ? t('م') : t('ص');
    h = h % 12 || 12;
    return `${h}:${m} ${ampm}`;
  } catch {
    return '';
  }
};

export const CallsScreen: React.FC<CallsScreenProps> = ({ onBack, onOpenConversation }) => {
  const dl = useDirStyles(baseDl);
  const styles = useDirStyles(baseStyles);
  const dark = useDarkMode();
  const insets = useSafeAreaInsets();
  const { setHeader } = useAppChrome();
  const [calls, setCalls] = useState<CallLogEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    setHeader({
      title: t('المكالمات'),
      sub: t('سجل المكالمات الصوتية'),
      onBack,
      right: <Ionicons name="call" size={21} color="#FFFFFF" />,
    });
    return () => setHeader(null);
  }, [setHeader, onBack]);

  const load = useCallback(async (silent = false) => {
    try {
      const res = await apiClient.get('/crm/calls/history', { params: { limit: 150 } });
      setCalls(Array.isArray(res.data?.calls) ? res.data.calls : []);
    } catch {
      if (!silent) setCalls([]);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void (async () => {
      // Defer the first setState past the effect body (async continuation) —
      // react-hooks/set-state-in-effect rejects a synchronous cascade.
      await Promise.resolve();
      void load();
    })();
  }, [load]);

  // Live invalidation — a finished call drops a bubble server-side; refresh
  // quietly a breath later so the row appears without a manual pull.
  useEffect(() => {
    const off = realtime.on((ev) => {
      if (ev?.type === 'call.event' && ev?.data?.callState === 'idle') {
        setTimeout(() => void load(true), 1200);
      }
    });
    return off;
  }, [load]);

  const displayName = useCallback((c: CallLogEntry): string => {
    const n = (c.contact_name || '').trim();
    if (n && !/^\+?\d{6,}$/.test(n.replace(/\s/g, ''))) return n;
    const phone = (c.contact_phone || c.peer || '').replace(/\D/g, '');
    return phone ? `+${phone}` : n || t('رقم غير معروف');
  }, []);

  const openChat = useCallback(
    async (c: CallLogEntry) => {
      if (!c.conversation_id) return;
      const conv = await fetchConversationById(c.conversation_id).catch(() => null);
      if (conv) onOpenConversation(conv);
    },
    [onOpenConversation]
  );

  const redial = useCallback((c: CallLogEntry) => {
    const to = (c.contact_phone || c.peer || '').replace(/\D/g, '');
    if (!to) return;
    void callService.dial(to, null);
  }, []);

  const rows = useMemo(() => {
    // Group under day headers, WhatsApp-call-log style.
    const out: ({ kind: 'day'; day: string } | { kind: 'call'; call: CallLogEntry })[] = [];
    let lastDay = '';
    for (const c of calls) {
      const d = dayLabel(c.at);
      if (d !== lastDay) {
        out.push({ kind: 'day', day: d });
        lastDay = d;
      }
      out.push({ kind: 'call', call: c });
    }
    return out;
  }, [calls]);

  const renderItem = useCallback(
    ({ item }: { item: (typeof rows)[number] }) => {
      if (item.kind === 'day') {
        return (
          <Text style={[styles.dayHeader, dark && dl.dayHeader]}>{item.day}</Text>
        );
      }
      const c = item.call;
      const missed = c.missed;
      const incoming = c.direction === 'incoming';
      const arrowName = incoming ? 'arrow-down-left' : 'arrow-up-right';
      const arrowColor = missed ? '#EA0038' : '#00A884';
      const name = displayName(c);
      const subtitleParts: string[] = [];
      if (c.answered_elsewhere) subtitleParts.push(t('تم الرد على جهاز آخر'));
      else if (incoming) subtitleParts.push(missed ? t('فائتة') : t('واردة'));
      else subtitleParts.push(missed ? t('لم يتم الرد') : t('صادرة'));
      if (c.duration > 0) subtitleParts.push(fmtDur(c.duration));

      return (
        <TouchableOpacity
          style={[styles.row, dark && dl.row]}
          activeOpacity={0.65}
          onPress={() => void openChat(c)}
        >
          <ChatAvatar
            conversation={{
              id: c.conversation_id ?? 0,
              contact_jid: `${c.peer}@s.whatsapp.net`,
              contact_avatar: c.contact_avatar ?? null,
              custom_avatar: null,
            }}
            title={name}
            size={44}
            dark={dark}
          />
          <View style={styles.rowBody}>
            <Text
              style={[
                styles.rowName,
                dark && dl.rowName,
                missed && styles.rowNameMissed,
              ]}
              numberOfLines={1}
            >
              {name}
            </Text>
            <View style={styles.rowSubWrap}>
              <MaterialCommunityIcons name={arrowName} size={15} color={arrowColor} />
              <Text style={[styles.rowSub, dark && dl.rowSub]} numberOfLines={1}>
                {' '}
                {subtitleParts.join(' • ')}
                {c.video ? ` • ${t('فيديو')}` : ''}
              </Text>
            </View>
          </View>
          <View style={styles.rowTrailing}>
            <Text style={[styles.rowTime, dark && dl.rowTime]}>{timeLabel(c.at)}</Text>
            <TouchableOpacity
              style={styles.callBtn}
              hitSlop={10}
              onPress={() => redial(c)}
              activeOpacity={0.7}
            >
              <Ionicons
                name={c.video ? 'videocam-outline' : 'call-outline'}
                size={22}
                color={dark ? ChatDark.textSub : '#667781'}
              />
            </TouchableOpacity>
          </View>
        </TouchableOpacity>
      );
    },
    [dark, dl, styles, displayName, openChat, redial]
  );

  const keyExtractor = useCallback(
    (item: (typeof rows)[number], idx: number) =>
      item.kind === 'day' ? `day-${item.day}-${idx}` : `call-${item.call.id}`,
    []
  );

  return (
    <View style={[styles.screen, dark && dl.screen, { paddingBottom: insets.bottom }]}>
      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator size="large" color={Colors.primary} />
        </View>
      ) : calls.length === 0 ? (
        <View style={styles.center}>
          <View style={[styles.emptyIconWrap, dark && dl.emptyIconWrap]}>
            <Ionicons name="call-outline" size={44} color={dark ? ChatDark.meta : '#8696A0'} />
          </View>
          <Text style={[styles.emptyTitle, dark && dl.emptyTitle]}>{t('لا توجد مكالمات بعد')}</Text>
          <Text style={[styles.emptySub, dark && dl.emptySub]}>
            {t('مكالماتك الصوتية هتظهر هنا — دوس على زر الاتصال في أي محادثة')}
          </Text>
        </View>
      ) : (
        <FlatList
          data={rows}
          renderItem={renderItem}
          keyExtractor={keyExtractor}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => {
                setRefreshing(true);
                void load(true);
              }}
              tintColor={Colors.primary}
              colors={[Colors.primary]}
            />
          }
          contentContainerStyle={{ paddingBottom: 24 }}
        />
      )}
    </View>
  );
};

const baseStyles = StyleSheet.create({
    screen: { flex: 1, backgroundColor: '#FFFFFF' },
    center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32 },
    emptyIconWrap: {
      width: 88,
      height: 88,
      borderRadius: 44,
      backgroundColor: '#F0F2F5',
      alignItems: 'center',
      justifyContent: 'center',
      marginBottom: 18,
    },
    emptyTitle: { fontSize: 17, fontWeight: '700', color: '#111B21', marginBottom: 8 },
    emptySub: { fontSize: 13.5, color: '#667781', textAlign: 'center', lineHeight: 20 },
    dayHeader: {
      fontSize: 12.5,
      fontWeight: '700',
      color: '#667781',
      paddingHorizontal: 16,
      paddingTop: 16,
      paddingBottom: 6,
    },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: 14,
      paddingVertical: 9,
      backgroundColor: '#FFFFFF',
    },
    rowBody: { flex: 1, marginHorizontal: 12, justifyContent: 'center' },
    rowName: { fontSize: 16.5, fontWeight: '600', color: '#111B21' },
    rowNameMissed: { color: '#EA0038' },
    rowSubWrap: { flexDirection: 'row', alignItems: 'center', marginTop: 2 },
    rowSub: { fontSize: 13, color: '#667781' },
    rowTrailing: { alignItems: 'flex-end', justifyContent: 'center', gap: 2 },
    rowTime: { fontSize: 12, color: '#8696A0' },
    callBtn: { padding: 4 },
  });

const baseDl = StyleSheet.create({
    screen: { backgroundColor: ChatDark.bg },
    emptyIconWrap: { backgroundColor: ChatDark.surfaceAlt },
    emptyTitle: { color: ChatDark.text },
    emptySub: { color: ChatDark.textSub },
    dayHeader: { color: ChatDark.meta },
    row: { backgroundColor: ChatDark.bg },
    rowName: { color: ChatDark.text },
    rowSub: { color: ChatDark.textSub },
    rowTime: { color: ChatDark.meta },
  });
