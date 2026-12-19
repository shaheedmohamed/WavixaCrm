import React, { useEffect, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Modal,
  Pressable,
  FlatList,
  ActivityIndicator,
} from 'react-native';
import { Image } from 'expo-image';
import { Ionicons } from '@expo/vector-icons';
import { chatService } from '../services/chatService';
import { realtime } from '../services/realtime';
import { resolveUrl } from '../services/media';
import { StatusViewerRow } from '../types/crm';
import { useDarkMode } from '../hooks/useDarkMode';
import { ChatDark } from '../constants/theme';
import { t, useDirStyles } from '../services/i18n';

const fmtTime = (iso?: string | null): string => {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    let h = d.getHours();
    const m = String(d.getMinutes()).padStart(2, '0');
    const ap = h >= 12 ? t('م') : t('ص');
    h = h % 12 || 12;
    return `${h}:${m} ${ap}`;
  } catch {
    return '';
  }
};

// WhatsApp's "شوهدت من N" sheet — slides over the status viewer for OUR
// own stories. Live-updates via the status.viewer realtime event.
export const StatusViewersSheet: React.FC<{
  visible: boolean;
  statusId: number | null;
  onClose: () => void;
}> = ({ visible, statusId, onClose }) => {
  const styles = useDirStyles(baseStyles);
  const dark = useDarkMode();
  // Fetched rows are keyed by statusId — loading is derived (key mismatch
  // = this status hasn't resolved yet) so the effect never setStates
  // synchronously.
  const [loaded, setLoaded] = useState<{ key: number; rows: StatusViewerRow[] } | null>(null);
  const loading = !statusId || loaded?.key !== statusId;
  const viewers = loading ? [] : loaded.rows;

  useEffect(() => {
    if (!visible || !statusId) return;
    let live = true;
    chatService
      .getStatusViewers(statusId)
      .then((res) => {
        if (live) setLoaded({ key: statusId, rows: res?.viewers || [] });
      })
      .catch(() => {
        if (live) setLoaded({ key: statusId, rows: [] });
      });
    return () => {
      live = false;
    };
  }, [visible, statusId]);

  // A new viewer while the sheet is open lands inline (the sheet only shows
  // for OUR status so the event's status_id check is the full guard).
  useEffect(() => {
    if (!visible || !statusId) return;
    const off = realtime.on((ev) => {
      if (ev.type === 'status.viewer' && ev.data?.status_id === statusId) {
        setLoaded((prev) => {
          const base = prev?.key === statusId ? prev.rows : [];
          const phone = ev.data.viewer_phone;
          const idx = base.findIndex((v) => v.viewer_phone === phone);
          let rows: StatusViewerRow[];
          if (idx >= 0) {
            rows = [...base];
            rows[idx] = {
              ...rows[idx],
              viewed_at: ev.data.viewed_at ?? rows[idx].viewed_at,
              liked_at: ev.data.liked_at ?? rows[idx].liked_at,
              reaction: ev.data.reaction !== undefined ? ev.data.reaction : rows[idx].reaction,
            };
          } else {
            rows = [
              {
                viewer_phone: phone,
                name: `+${phone}`,
                viewed_at: ev.data.viewed_at,
                liked_at: ev.data.liked_at,
                reaction: ev.data.reaction,
              },
              ...base,
            ];
          }
          return { key: statusId, rows };
        });
      }
    });
    return off;
  }, [visible, statusId]);

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose} />
      <View style={[styles.sheet, dark && { backgroundColor: ChatDark.surface }]}>
        <View style={styles.handle} />
        <Text style={[styles.title, dark && { color: ChatDark.text }]}>
          {t('شوهدت من')} {viewers.length}
        </Text>
        {loading ? (
          <ActivityIndicator style={{ marginVertical: 24 }} color="#25D366" />
        ) : viewers.length === 0 ? (
          <View style={styles.empty}>
            <Ionicons name="eye-off-outline" size={40} color={dark ? ChatDark.meta : '#8696A0'} />
            <Text style={[styles.emptyText, dark && { color: ChatDark.meta }]}>
              {t('لم يشاهدها أحد بعد')}
            </Text>
          </View>
        ) : (
          <FlatList
            data={viewers}
            keyExtractor={(v) => v.viewer_phone}
            renderItem={({ item: v }) => (
              <View style={styles.row}>
                <View>
                  <View style={[styles.avatar, dark && { backgroundColor: ChatDark.surfaceAlt }]}>
                    {v.avatar ? (
                      <Image source={{ uri: resolveUrl(v.avatar) ?? undefined }} style={styles.avatarImg} />
                    ) : (
                      <Ionicons name="person" size={18} color={dark ? ChatDark.meta : '#8696A0'} />
                    )}
                  </View>
                  {v.reaction || v.liked_at ? (
                    <Text style={styles.reactionBadge}>{v.reaction || '❤️'}</Text>
                  ) : null}
                </View>
                <View style={styles.rowText}>
                  <Text style={[styles.name, dark && { color: ChatDark.text }]} numberOfLines={1}>
                    {v.name}
                  </Text>
                  <Text style={[styles.time, dark && { color: ChatDark.meta }]}>
                    {fmtTime(v.viewed_at)}
                  </Text>
                </View>
              </View>
            )}
          />
        )}
      </View>
    </Modal>
  );
};

const baseStyles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)' },
  sheet: {
    backgroundColor: '#FFFFFF',
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
    maxHeight: '70%',
    minHeight: 240,
    paddingTop: 8,
    paddingHorizontal: 16,
    paddingBottom: 20,
  },
  handle: {
    alignSelf: 'center',
    width: 40,
    height: 4,
    borderRadius: 2,
    backgroundColor: '#C4CCD1',
    marginBottom: 10,
  },
  title: { fontSize: 15, fontWeight: '700', color: '#111B21', marginBottom: 8, textAlign: 'right' },
  empty: { alignItems: 'center', paddingVertical: 28, gap: 8 },
  emptyText: { color: '#8696A0', fontSize: 13.5 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 8 },
  avatar: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: '#DFE5E7',
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  avatarImg: { width: 40, height: 40 },
  rowText: { flex: 1, alignItems: 'flex-end' },
  name: { fontSize: 15, fontWeight: '600', color: '#111B21' },
  time: { fontSize: 12.5, color: '#8696A0', marginTop: 1 },
  // Emoji badge overlapped on the avatar's lower corner — how WhatsApp
  // marks a reactor inside the viewers list.
  reactionBadge: {
    position: 'absolute',
    bottom: -3,
    end: -5,
    fontSize: 15,
  },
});
