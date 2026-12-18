import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { Image } from 'expo-image';
import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ChatAvatar } from './ChatAvatar';
import { KeyboardSafeView } from './KeyboardSafeView';
import type { PendingMedia } from './MediaComposerModal';
import { chatService } from '../services/chatService';
import { formatBytes } from '../services/media';
import { Conversation } from '../types/crm';
import { Colors, ChatDark } from '../constants/theme';
import { useDarkMode } from '../hooks/useDarkMode';
import { isRTL, t, tf, useDirStyles } from '../services/i18n';

const MAX_TARGETS = 5;

interface ShareTargetPickerModalProps {
  visible: boolean;
  files: PendingMedia[];
  text?: string | null;
  onClose: () => void;
  onStatusPick: () => void;
  onTargetsPick: (targets: Conversation[]) => void;
}

const typeLabel = (type: PendingMedia['type']) => {
  if (type === 'image') return t('صورة');
  if (type === 'video') return t('فيديو');
  if (type === 'audio' || type === 'voice') return t('صوت');
  return t('ملف');
};

const typeIcon = (type: PendingMedia['type']) => {
  if (type === 'image') return 'image-outline';
  if (type === 'video') return 'videocam-outline';
  if (type === 'audio' || type === 'voice') return 'musical-notes-outline';
  return 'document-outline';
};

export const ShareTargetPickerModal: React.FC<ShareTargetPickerModalProps> = ({
  visible,
  files,
  text,
  onClose,
  onStatusPick,
  onTargetsPick,
}) => {
  const dl = useDirStyles(baseDl);
  const styles = useDirStyles(baseStyles);
  const insets = useSafeAreaInsets();
  const dark = useDarkMode();
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [selected, setSelected] = useState<Conversation[]>([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(false);
  const [starting, setStarting] = useState(false);
  const fetchSeq = useRef(0);

  useEffect(() => {
    if (!visible) return;
    const seq = ++fetchSeq.current;
    const timer = setTimeout(async () => {
      setLoading(true);
      try {
        const q = search.trim();
        const res = await chatService.getConversations(
          q
            ? { search: q, per_page: 50, include_groups: true }
            : { per_page: 50, include_groups: true }
        );
        if (fetchSeq.current === seq && res.success && res.conversations) {
          setConversations(res.conversations);
        }
      } catch {
      } finally {
        if (fetchSeq.current === seq) setLoading(false);
      }
    }, search.trim() ? 350 : 0);
    return () => clearTimeout(timer);
  }, [visible, search]);

  useEffect(() => {
    if (!visible) return;
    const timer = setTimeout(() => {
      setSearch('');
      setSelected([]);
    }, 0);
    return () => clearTimeout(timer);
  }, [visible]);

  const phoneQuery = useMemo(() => {
    const raw = search.trim();
    if (!raw || !/^[\d+\s()-]+$/.test(raw)) return null;
    const digits = raw.replace(/\D/g, '');
    return digits.length >= 6 ? digits : null;
  }, [search]);

  const title = (c: Conversation) =>
    c.contact_name ||
    (c.contact_username ? `@${c.contact_username}` : null) ||
    (c.contact_phone ? `+${c.contact_phone}` : t('عميل واتساب'));

  const isSelected = (id: number) => selected.some((c) => c.id === id);

  const toggle = (c: Conversation) => {
    setSelected((prev) => {
      if (prev.some((x) => x.id === c.id)) return prev.filter((x) => x.id !== c.id);
      if (prev.length >= MAX_TARGETS) return prev;
      return [...prev, c];
    });
  };

  const listData = useMemo(() => {
    const ids = new Set(conversations.map((c) => c.id));
    return [...selected.filter((c) => !ids.has(c.id)), ...conversations];
  }, [conversations, selected]);

  const pickPhone = async () => {
    if (!phoneQuery || starting) return;
    setStarting(true);
    try {
      const res = await chatService.startConversation(phoneQuery);
      const conv = res?.conversation as Conversation | undefined;
      if (res?.success && conv?.id) {
        setConversations((prev) =>
          prev.some((c) => c.id === conv.id) ? prev : [conv, ...prev]
        );
        setSelected((prev) =>
          prev.some((c) => c.id === conv.id) || prev.length >= MAX_TARGETS
            ? prev
            : [...prev, conv]
        );
      } else {
        Alert.alert(t('فشل'), res?.message || t('تعذر بدء المحادثة مع هذا الرقم'));
      }
    } catch (e: any) {
      Alert.alert(t('فشل'), e.response?.data?.message || t('تعذر بدء المحادثة مع هذا الرقم'));
    } finally {
      setStarting(false);
    }
  };

  const fileSummary = files.length
    ? files.length === 1
      ? typeLabel(files[0].type)
      : tf('{} ملفات', files.length)
    : text
      ? t('نص')
      : '';

  const renderCheck = (on: boolean) => (
    <View style={[styles.check, dark && dl.check, on && styles.checkOn]}>
      {on ? <Ionicons name="checkmark" size={14} color="#FFFFFF" /> : null}
    </View>
  );

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <KeyboardSafeView style={[styles.container, dark && dl.container, { paddingTop: Math.max(insets.top, 10) }]}>
        <View style={[styles.header, dark && dl.header]}>
          <TouchableOpacity onPress={onClose} style={styles.closeBtn} hitSlop={8}>
            <Ionicons name="close" size={22} color={dark ? ChatDark.text : '#111B21'} />
          </TouchableOpacity>
          <View style={styles.headerTextWrap}>
            <Text style={[styles.title, dark && dl.title]}>{t('مشاركة عبر CareBot')}</Text>
            {fileSummary ? (
              <Text style={[styles.headerSub, dark && dl.headerSub]} numberOfLines={1}>
                {fileSummary}
              </Text>
            ) : null}
          </View>
          {selected.length > 0 ? (
            <Text style={[styles.count, dark && dl.count]}>{selected.length}</Text>
          ) : null}
        </View>

        <View style={[styles.searchWrap, dark && dl.searchWrap]}>
          <Ionicons name="search" size={16} color={dark ? ChatDark.meta : '#8696A0'} />
          <TextInput
            style={[styles.search, dark && dl.search]}
            placeholder={t('ابحث في المحادثات أو اكتب رقم...')}
            placeholderTextColor={dark ? ChatDark.meta : '#8696A0'}
            value={search}
            onChangeText={setSearch}
            textAlign={isRTL() ? 'right' : 'left'}
          />
        </View>

        {files.length > 0 ? (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.previewScroll}
          >
            {files.map((file, idx) => (
              <View key={`${file.uri}-${idx}`} style={[styles.previewCard, dark && dl.previewCard]}>
                {file.type === 'image' ? (
                  <Image source={{ uri: file.uri }} style={styles.previewImage} contentFit="cover" />
                ) : (
                  <View style={[styles.previewIconWrap, dark && dl.previewIconWrap]}>
                    <Ionicons name={typeIcon(file.type) as any} size={25} color={Colors.primary} />
                  </View>
                )}
                <Text style={[styles.previewName, dark && dl.previewName]} numberOfLines={1}>
                  {file.name || typeLabel(file.type)}
                </Text>
                <Text style={[styles.previewMeta, dark && dl.previewMeta]} numberOfLines={1}>
                  {typeLabel(file.type)}{file.fileSize ? ` • ${formatBytes(file.fileSize)}` : ''}
                </Text>
              </View>
            ))}
          </ScrollView>
        ) : text ? (
          <View style={[styles.textPreview, dark && dl.textPreview]}>
            <Ionicons name="chatbox-ellipses-outline" size={18} color={Colors.primary} />
            <Text style={[styles.textPreviewBody, dark && dl.textPreviewBody]} numberOfLines={2}>
              {text}
            </Text>
          </View>
        ) : null}

        <TouchableOpacity style={[styles.statusRow, dark && dl.statusRow]} onPress={onStatusPick} activeOpacity={0.75}>
          <View style={styles.statusIconOuter}>
            <View style={styles.statusIconInner}>
              <Ionicons name="add" size={23} color="#FFFFFF" />
            </View>
          </View>
          <View style={styles.rowInfo}>
            <Text style={[styles.rowTitle, dark && dl.rowTitle]}>{t('حالتي')}</Text>
            <Text style={[styles.rowSub, dark && dl.rowSub]}>{t('نشرها كتحديث حالة')}</Text>
          </View>
          <Ionicons name="chevron-forward" size={19} color={dark ? ChatDark.meta : '#8696A0'} />
        </TouchableOpacity>

        {loading && conversations.length === 0 ? (
          <ActivityIndicator size="large" color={Colors.primary} style={{ marginTop: 40 }} />
        ) : (
          <FlatList
            data={listData}
            keyExtractor={(c) => String(c.id)}
            contentContainerStyle={{ paddingBottom: 12 }}
            keyboardShouldPersistTaps="handled"
            ListHeaderComponent={
              phoneQuery ? (
                <TouchableOpacity
                  style={[styles.row, dark && dl.row]}
                  onPress={pickPhone}
                  disabled={starting}
                  activeOpacity={0.7}
                >
                  <View style={[styles.phoneIcon, dark && dl.phoneIcon]}>
                    <Ionicons name="person-add" size={20} color={Colors.primary} />
                  </View>
                  <View style={styles.rowInfo}>
                    <Text style={[styles.rowTitle, dark && dl.rowTitle]} numberOfLines={1}>{t('إرسال إلى رقم جديد')}</Text>
                    <Text style={[styles.rowSub, dark && dl.rowSub]} numberOfLines={1}>+{phoneQuery}</Text>
                  </View>
                  {starting ? (
                    <ActivityIndicator size="small" color={Colors.primary} />
                  ) : (
                    <Ionicons name="add" size={22} color={Colors.primary} />
                  )}
                </TouchableOpacity>
              ) : undefined
            }
            ListEmptyComponent={
              <View style={styles.empty}>
                <MaterialCommunityIcons name="chat-outline" size={44} color={dark ? ChatDark.meta : '#8696A0'} />
                <Text style={[styles.emptyText, dark && dl.emptyText]}>
                  {search.trim() ? t('لا توجد نتائج') : t('لا توجد محادثات')}
                </Text>
              </View>
            }
            renderItem={({ item }) => {
              const on = isSelected(item.id);
              return (
                <TouchableOpacity
                  style={[styles.row, dark && dl.row, on && (dark ? dl.rowOn : styles.rowOn)]}
                  onPress={() => toggle(item)}
                  activeOpacity={0.7}
                >
                  <ChatAvatar conversation={item} title={title(item)} size={44} dark={dark} />
                  <View style={styles.rowInfo}>
                    <Text style={[styles.rowTitle, dark && dl.rowTitle]} numberOfLines={1}>{title(item)}</Text>
                    {item.contact_phone ? (
                      <Text style={[styles.rowSub, dark && dl.rowSub]} numberOfLines={1}>+{item.contact_phone}</Text>
                    ) : null}
                  </View>
                  {renderCheck(on)}
                </TouchableOpacity>
              );
            }}
          />
        )}

        <TouchableOpacity
          style={[
            styles.sendBtn,
            { marginBottom: Math.max(insets.bottom, 12) },
            selected.length === 0 && styles.sendBtnDisabled,
          ]}
          onPress={() => selected.length > 0 && onTargetsPick(selected)}
          disabled={selected.length === 0}
          activeOpacity={0.85}
        >
          <Text style={styles.sendBtnText}>
            {t('إرسال')}{selected.length ? ` (${selected.length})` : ''}
          </Text>
        </TouchableOpacity>
      </KeyboardSafeView>
    </Modal>
  );
};

const baseStyles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#FFFFFF',
  },
  header: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 10,
    gap: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#E2E8F0',
  },
  closeBtn: {
    padding: 4,
  },
  headerTextWrap: {
    flex: 1,
    alignItems: 'flex-end',
  },
  title: {
    fontSize: 16,
    fontWeight: '800',
    color: '#111B21',
  },
  headerSub: {
    marginTop: 1,
    fontSize: 11.5,
    color: '#8696A0',
  },
  count: {
    fontSize: 13,
    fontWeight: '800',
    color: Colors.primary,
    backgroundColor: '#E7F6EF',
    borderRadius: 10,
    paddingHorizontal: 8,
    paddingVertical: 2,
    overflow: 'hidden',
  },
  searchWrap: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    backgroundColor: '#F0F2F5',
    borderRadius: 10,
    margin: 10,
    paddingHorizontal: 10,
    gap: 6,
  },
  search: {
    flex: 1,
    paddingVertical: 8,
    fontSize: 13,
    color: '#111B21',
  },
  previewScroll: {
    paddingHorizontal: 10,
    paddingBottom: 8,
    gap: 8,
  },
  previewCard: {
    width: 92,
    borderRadius: 12,
    backgroundColor: '#F6F7F9',
    padding: 5,
  },
  previewImage: {
    width: 82,
    height: 62,
    borderRadius: 8,
    backgroundColor: '#D9DEE3',
  },
  previewIconWrap: {
    width: 82,
    height: 62,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#E7F6EF',
  },
  previewName: {
    marginTop: 5,
    fontSize: 10.5,
    fontWeight: '700',
    color: '#111B21',
    textAlign: 'center',
  },
  previewMeta: {
    marginTop: 1,
    fontSize: 9.5,
    color: '#8696A0',
    textAlign: 'center',
  },
  textPreview: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 8,
    marginHorizontal: 12,
    marginBottom: 8,
    borderRadius: 12,
    backgroundColor: '#F0F2F5',
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  textPreviewBody: {
    flex: 1,
    fontSize: 12.5,
    lineHeight: 18,
    color: '#111B21',
    textAlign: 'right',
  },
  statusRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 10,
    gap: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: '#E2E8F0',
    backgroundColor: '#FFFFFF',
  },
  statusIconOuter: {
    width: 48,
    height: 48,
    borderRadius: 24,
    borderWidth: 2,
    borderColor: '#25D366',
    alignItems: 'center',
    justifyContent: 'center',
  },
  statusIconInner: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: '#25D366',
    alignItems: 'center',
    justifyContent: 'center',
  },
  row: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 9,
    gap: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#F0F2F5',
  },
  rowOn: {
    backgroundColor: '#E7F6EF',
  },
  phoneIcon: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: '#E7F6EF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  rowInfo: {
    flex: 1,
    alignItems: 'flex-end',
  },
  rowTitle: {
    fontSize: 14.5,
    fontWeight: '700',
    color: '#111B21',
  },
  rowSub: {
    marginTop: 1,
    fontSize: 11.5,
    color: '#8696A0',
  },
  check: {
    width: 20,
    height: 20,
    borderRadius: 10,
    borderWidth: 1.5,
    borderColor: '#B7C0C7',
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkOn: {
    backgroundColor: Colors.primary,
    borderColor: Colors.primary,
  },
  empty: {
    alignItems: 'center',
    paddingTop: 54,
    paddingHorizontal: 30,
  },
  emptyText: {
    marginTop: 12,
    fontSize: 13,
    color: '#8696A0',
    textAlign: 'center',
  },
  sendBtn: {
    marginHorizontal: 12,
    marginTop: 6,
    backgroundColor: Colors.primary,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 12,
  },
  sendBtnDisabled: {
    opacity: 0.45,
  },
  sendBtnText: {
    color: '#FFFFFF',
    fontSize: 14.5,
    fontWeight: '800',
  },
});

const baseDl = StyleSheet.create({
  container: { backgroundColor: ChatDark.bg },
  header: { borderBottomColor: ChatDark.hairline },
  title: { color: ChatDark.text },
  headerSub: { color: ChatDark.meta },
  count: { backgroundColor: 'rgba(0,168,132,0.18)' },
  searchWrap: { backgroundColor: ChatDark.insetBg },
  search: { color: ChatDark.text },
  previewCard: { backgroundColor: ChatDark.surface },
  previewIconWrap: { backgroundColor: 'rgba(0,168,132,0.16)' },
  previewName: { color: ChatDark.text },
  previewMeta: { color: ChatDark.meta },
  textPreview: { backgroundColor: ChatDark.insetBg },
  textPreviewBody: { color: ChatDark.text },
  statusRow: { backgroundColor: ChatDark.surface, borderColor: ChatDark.hairline },
  row: { borderBottomColor: ChatDark.hairline },
  rowOn: { backgroundColor: 'rgba(0,168,132,0.14)' },
  phoneIcon: { backgroundColor: 'rgba(0,168,132,0.16)' },
  rowTitle: { color: ChatDark.text },
  rowSub: { color: ChatDark.meta },
  check: { borderColor: ChatDark.meta },
  emptyText: { color: ChatDark.meta },
});
