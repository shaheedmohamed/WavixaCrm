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
import { resolveUrl, statusMediaSrc } from '../services/media';
import { StatusItem, StatusPrivacy, StatusViewerRow } from '../types/crm';
import { useDarkMode } from '../hooks/useDarkMode';
import { ChatDark } from '../constants/theme';
import { t, tf, useDirStyles } from '../services/i18n';

// WhatsApp's viewers sheet uses relative times («1 minute ago»), not the
// clock stamps the rest of the app shows.
const agoText = (iso?: string | null): string => {
  if (!iso) return '';
  const s = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 45) return t('الآن');
  const m = Math.floor(s / 60);
  if (m < 60) {
    if (m === 1) return t('منذ دقيقة');
    if (m === 2) return t('منذ دقيقتين');
    return m <= 10 ? tf('منذ {} دقائق', m) : tf('منذ {} دقيقة', m);
  }
  const h = Math.floor(m / 60);
  if (h < 24) {
    if (h === 1) return t('منذ ساعة');
    if (h === 2) return t('منذ ساعتين');
    return h <= 10 ? tf('منذ {} ساعات', h) : tf('منذ {} ساعة', h);
  }
  const d = Math.floor(h / 24);
  if (d === 1) return t('أمس');
  return tf('منذ {} يوم', d);
};

const privacyLabel = (p?: StatusPrivacy | null): string => {
  if (!p || p.mode === 'contacts') return t('جهات الاتصال');
  if (p.mode === 'except') return tf('جهات الاتصال ما عدا {}', p.list.length);
  return tf('مشاركة مع {}', p.list.length);
};

// WhatsApp's viewers sheet — the tall dark panel you swipe up to on your
// own story: status thumbnail with eye+count, «Add status», the audience
// label, the viewers list (reaction badge on avatar, relative time, reply
// icon), and the E2EE footer. Live-updates via the status.viewer event.
export const StatusViewersSheet: React.FC<{
  visible: boolean;
  /** The own status being watched — drives the thumbnail + viewers fetch. */
  status: StatusItem | null;
  viewerCount?: number | null;
  privacy?: StatusPrivacy | null;
  onAddStatus?: () => void;
  /** Reply icon on a viewer row → open their 1:1 chat. */
  onOpenViewer?: (row: StatusViewerRow) => void;
  /** ⋮ menu → the same delete flow as the viewer's ellipsis. */
  onDeleteStatus?: () => void;
  onClose: () => void;
}> = ({ visible, status, viewerCount, privacy, onAddStatus, onOpenViewer, onDeleteStatus, onClose }) => {
  const styles = useDirStyles(baseStyles);
  const dark = useDarkMode();
  const statusId = status && status.id > 0 ? status.id : null;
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
                conversation_id: ev.data.conversation_id ?? null,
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

  const count = viewerCount ?? viewers.length;
  const thumbUri = status ? statusMediaSrc(status) : null;

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose} />
      <View style={[styles.sheet, dark && { backgroundColor: ChatDark.bg }]}>
        {/* Top bar — close + the status's ⋮ menu (same delete flow as the
            viewer's ellipsis). */}
        <View style={styles.topBar}>
          <Pressable onPress={onClose} hitSlop={12}>
            <Ionicons name="close" size={24} color={dark ? ChatDark.text : '#111B21'} />
          </Pressable>
          {onDeleteStatus ? (
            <Pressable onPress={onDeleteStatus} hitSlop={12}>
              <Ionicons name="ellipsis-vertical" size={19} color={dark ? ChatDark.text : '#111B21'} />
            </Pressable>
          ) : (
            <View style={{ width: 19 }} />
          )}
        </View>

        {/* Status thumbnail (eye + count) beside the «Add status» circle —
            WhatsApp's header pair on this sheet. */}
        <View style={styles.thumbRow}>
          <View style={styles.thumbWrap}>
            {status?.type === 'text' ? (
              <View style={[styles.thumb, { backgroundColor: status.background_color || '#075E54' }]}>
                <Text numberOfLines={5} style={styles.thumbText}>
                  {status.body}
                </Text>
              </View>
            ) : status?.type === 'voice' ? (
              <View style={[styles.thumb, styles.thumbVoice]}>
                <Ionicons name="mic" size={22} color="#FFFFFF" />
              </View>
            ) : thumbUri ? (
              <Image source={{ uri: thumbUri }} style={styles.thumb} />
            ) : (
              <View style={[styles.thumb, styles.thumbVoice]}>
                <Ionicons name="image" size={20} color="#FFFFFF" />
              </View>
            )}
            <View style={styles.thumbEye}>
              <Ionicons name="eye" size={12} color="#FFFFFF" />
              <Text style={styles.thumbEyeText}>{count}</Text>
            </View>
          </View>
          {onAddStatus ? (
            <Pressable onPress={onAddStatus} style={styles.addCol} hitSlop={8}>
              <View style={styles.addCircle}>
                <Ionicons name="add" size={28} color={dark ? ChatDark.text : '#111B21'} />
              </View>
              <Text style={[styles.addLabel, dark && { color: ChatDark.text }]}>
                {t('إضافة حالة')}
              </Text>
            </Pressable>
          ) : null}
        </View>

        {/* Audience label — what the status's privacy resolves to. */}
        <View style={[styles.privacyRow, dark && { borderBottomColor: ChatDark.hairline }]}>
          <Ionicons name="people" size={16} color={dark ? ChatDark.meta : '#667781'} />
          <Text style={[styles.privacyText, dark && { color: ChatDark.text }]}>
            {privacyLabel(privacy)}
          </Text>
        </View>

        <Text style={[styles.viewsHeader, dark && { color: ChatDark.meta }]}>
          {tf('{} مشاهدة', count)}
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
                    {agoText(v.viewed_at)}
                  </Text>
                </View>
                {v.conversation_id && onOpenViewer ? (
                  <Pressable onPress={() => onOpenViewer(v)} hitSlop={10}>
                    <Ionicons
                      name="chatbubble-ellipses-outline"
                      size={21}
                      color={dark ? ChatDark.meta : '#667781'}
                    />
                  </Pressable>
                ) : null}
              </View>
            )}
          />
        )}

        <Text style={[styles.e2ee, dark && { color: ChatDark.meta }]}>
          {t('حالاتك مشفرة من الطرف إلى الطرف. ستختفي بعد 24 ساعة.')}
        </Text>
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
    height: '86%',
    paddingTop: 6,
    paddingHorizontal: 18,
    paddingBottom: 16,
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 8,
  },
  thumbRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 22,
    paddingTop: 6,
    paddingBottom: 12,
  },
  thumbWrap: { width: 58, position: 'relative' },
  thumb: {
    width: 58,
    height: 78,
    borderRadius: 10,
    overflow: 'hidden',
    backgroundColor: '#233138',
  },
  thumbText: { color: '#FFFFFF', fontSize: 7, padding: 4, textAlign: 'center' },
  thumbVoice: { alignItems: 'center', justifyContent: 'center' },
  // Eye + count overlay INSIDE the thumbnail's lower edge (WhatsApp puts
  // it over the story card, not under it).
  thumbEye: {
    position: 'absolute',
    bottom: 4,
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 8,
    backgroundColor: 'rgba(0,0,0,0.45)',
  },
  thumbEyeText: { color: '#FFFFFF', fontSize: 12, fontWeight: '700' },
  addCol: { alignItems: 'center', gap: 6 },
  addCircle: {
    width: 58,
    height: 58,
    borderRadius: 29,
    borderWidth: 1.5,
    borderColor: '#25D366',
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 10,
  },
  addLabel: { color: '#111B21', fontSize: 11.5, fontWeight: '600' },
  privacyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#E9EDEF',
  },
  privacyText: { color: '#111B21', fontSize: 14, fontWeight: '600' },
  viewsHeader: { color: '#667781', fontSize: 13, fontWeight: '700', marginTop: 10, marginBottom: 2, textAlign: 'right' },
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
  // Emoji badge overlapped on the avatar's lower corner — how WhatsApp
  // marks a reactor inside the viewers list.
  reactionBadge: {
    position: 'absolute',
    bottom: -3,
    end: -5,
    fontSize: 15,
  },
  rowText: { flex: 1, alignItems: 'flex-end' },
  name: { fontSize: 15, fontWeight: '600', color: '#111B21' },
  time: { fontSize: 12.5, color: '#8696A0', marginTop: 1 },
  e2ee: {
    color: '#8696A0',
    fontSize: 11.5,
    textAlign: 'center',
    paddingTop: 10,
  },
});
