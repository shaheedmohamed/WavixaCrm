import React, { useState, useEffect } from 'react';
import {
  Modal,
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ScrollView,
  TextInput,
  ActivityIndicator,
  Alert,
  Pressable,
} from 'react-native';
import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { KeyboardSafeView } from './KeyboardSafeView';
import { ChatList, Conversation } from '../types/crm';
import { FAVORITES_LIST_NAME } from '../services/chatPrefs';
import { Colors, ChatDark } from '../constants/theme';
import { useDarkMode } from '../hooks/useDarkMode';
import { isRTL, t, tf, useDirStyles } from '../services/i18n';

// WhatsApp-Business-style label colors — the picked swatch tints the
// list's tag on every conversation row (and the web UI shares the column).
const LIST_COLORS = [
  '#E11D48', '#F97316', '#F59E0B', '#16A34A',
  '#0D9488', '#2563EB', '#7C3AED', '#DB2777',
  '#4B5563', '#111B21',
];

interface AddToListModalProps {
  visible: boolean;
  conversations: Conversation[];
  chatLists: ChatList[];
  currentUserId?: number;
  isAgent?: boolean;
  isFavoriteCheck: (convId: number) => boolean;
  initialCreateOnly?: boolean;
  onClose: () => void;
  onToggleListMember: (list: ChatList, convIds: number[], shouldBeMember: boolean) => Promise<void>;
  onCreateList: (name: string, convIds: number[], color?: string | null) => Promise<void>;
  onSetListColor?: (list: ChatList, color: string | null) => Promise<void>;
  onDeleteList: (list: ChatList) => Promise<void>;
  onToggleFavorite: (conv: Conversation) => void;
  onClaimToMine?: (conv: Conversation) => Promise<void>;
  onToggleArchive?: (conv: Conversation) => void;
}

export const AddToListModal: React.FC<AddToListModalProps> = ({
  visible,
  conversations,
  chatLists,
  currentUserId,
  isAgent = false,
  isFavoriteCheck,
  initialCreateOnly = false,
  onClose,
  onToggleListMember,
  onCreateList,
  onSetListColor,
  onDeleteList,
  onToggleFavorite,
  onClaimToMine,
  onToggleArchive,
}) => {
  const dl = useDirStyles(baseDl);
  const styles = useDirStyles(baseStyles);
  const insets = useSafeAreaInsets();
  const dark = useDarkMode();
  const [newListName, setNewListName] = useState('');
  const [newListColor, setNewListColor] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [busyListId, setBusyListId] = useState<number | string | null>(null);
  const [showCreateBox, setShowCreateBox] = useState(initialCreateOnly);
  const [colorEditListId, setColorEditListId] = useState<number | null>(null);

  useEffect(() => {
    if (visible) {
      Promise.resolve().then(() => {
        setNewListName('');
        setNewListColor(null);
        setColorEditListId(null);
        setShowCreateBox(
          initialCreateOnly ||
            chatLists.filter((l) => l.name !== FAVORITES_LIST_NAME).length === 0
        );
      });
    }
  }, [visible, initialCreateOnly, chatLists]);

  if (!visible) return null;

  const convIds = conversations.map((c) => c.id);
  const singleConv = conversations.length === 1 ? conversations[0] : null;
  const customLists = chatLists.filter((l) => l.name !== FAVORITES_LIST_NAME);

  const handleCreate = async () => {
    const trimmed = newListName.trim();
    if (!trimmed || creating) return;
    setCreating(true);
    try {
      await onCreateList(trimmed, convIds, newListColor);
      setNewListName('');
      setNewListColor(null);
      if (initialCreateOnly) {
        onClose();
      } else {
        setShowCreateBox(false);
      }
    } finally {
      setCreating(false);
    }
  };

  const confirmDelete = (list: ChatList) => {
    Alert.alert(
      t('حذف القائمة'),
      tf('هل تريد حذف قائمة "{}"؟ لن يتم حذف المحادثات الموجودة بداخلها.', list.name),
      [
        { text: t('إلغاء'), style: 'cancel' },
        {
          text: t('حذف'),
          style: 'destructive',
          onPress: () => onDeleteList(list),
        },
      ]
    );
  };

  const isGroup = Boolean(singleConv?.contact_jid?.includes('@g.us'));
  const isMine = Boolean(singleConv && singleConv.assigned_agent_id === currentUserId);
  const isArchived = Boolean(singleConv?.archived_at);
  const isFav = Boolean(singleConv && isFavoriteCheck(singleConv.id));

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardSafeView style={styles.backdrop}>
        <Pressable style={styles.backdropDismiss} onPress={onClose} />
        <View style={[styles.sheet, dark && dl.sheet, { paddingBottom: Math.max(insets.bottom, 14) + 6 }]}>
          <View style={[styles.handle, dark && dl.handle]} />

          <View style={[styles.header, dark && dl.header]}>
            <View style={styles.headerTextWrap}>
              <Text style={[styles.title, dark && dl.title]}>
                {initialCreateOnly && convIds.length === 0
                  ? t('إنشاء قائمة محادثات جديدة')
                  : t('إضافة إلى قائمة أو فلتر')}
              </Text>
              <Text style={[styles.subtitle, dark && dl.subtitle]}>
                {convIds.length > 1
                  ? tf('{} محادثات محددة', convIds.length)
                  : singleConv
                    ? singleConv.contact_name ||
                      (singleConv.contact_phone ? `+${singleConv.contact_phone}` : t('محادثة'))
                    : t('تنظيم المحادثات المتزامن مع الويب')}
              </Text>
            </View>
            <TouchableOpacity onPress={onClose} style={[styles.closeBtn, dark && dl.closeBtn]} hitSlop={8}>
              <Ionicons name="close" size={20} color={dark ? ChatDark.meta : '#667781'} />
            </TouchableOpacity>
          </View>

          <ScrollView
            style={styles.scroll}
            contentContainerStyle={styles.scrollContent}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
          >
            {singleConv && !initialCreateOnly && (
              <View style={styles.section}>
                <Text style={[styles.sectionTitle, dark && dl.sectionTitle]}>{t('الفلاتر الأساسية في التطبيق')}</Text>

                <View style={[styles.listRow, dark && dl.listRow, styles.listRowStatic]}>
                  <View style={[styles.iconCircle, { backgroundColor: dark ? 'rgba(0,168,132,0.16)' : '#E8F8F5' }]}>
                    <MaterialCommunityIcons
                      name={isGroup ? 'account-group-outline' : 'chat-outline'}
                      size={18}
                      color={dark ? '#00A884' : Colors.primaryDark}
                    />
                  </View>
                  <View style={styles.rowTextWrap}>
                    <Text style={[styles.rowTitle, dark && dl.rowTitle]}>{isGroup ? t('المجموعات') : t('الشاتات')}</Text>
                    <Text style={[styles.rowSub, dark && dl.rowSub]}>{t('مصنفة تلقائياً حسب نوع المحادثة')}</Text>
                  </View>
                  <View style={[styles.badgeChip, { backgroundColor: dark ? 'rgba(0,168,132,0.16)' : '#E8F8F5' }]}>
                    <Text style={[styles.badgeChipText, { color: dark ? '#00A884' : Colors.primaryDark }]}>{t('مُضمنة')}</Text>
                  </View>
                </View>

                <TouchableOpacity
                  style={[styles.listRow, dark && dl.listRow]}
                  onPress={() => onToggleFavorite(singleConv)}
                  activeOpacity={0.7}
                >
                  <View style={[styles.iconCircle, { backgroundColor: dark ? 'rgba(225,29,72,0.18)' : '#FFE4E6' }]}>
                    <Ionicons
                      name={isFav ? 'heart' : 'heart-outline'}
                      size={18}
                      color="#E11D48"
                    />
                  </View>
                  <View style={styles.rowTextWrap}>
                    <Text style={[styles.rowTitle, dark && dl.rowTitle]}>{t('المفضلة')}</Text>
                    <Text style={[styles.rowSub, dark && dl.rowSub]}>{t('وصول سريع من شريط الفلاتر العلوي')}</Text>
                  </View>
                  <View style={[styles.checkbox, dark && dl.checkbox, isFav && styles.checkboxChecked]}>
                    {isFav && <Ionicons name="checkmark" size={14} color="#FFFFFF" />}
                  </View>
                </TouchableOpacity>

                {!isGroup && onClaimToMine && (
                  <TouchableOpacity
                    style={[styles.listRow, dark && dl.listRow]}
                    disabled={isMine || busyListId === 'mine'}
                    onPress={async () => {
                      if (isMine) return;
                      setBusyListId('mine');
                      try {
                        await onClaimToMine(singleConv);
                      } finally {
                        setBusyListId(null);
                      }
                    }}
                    activeOpacity={0.7}
                  >
                    <View style={[styles.iconCircle, { backgroundColor: dark ? 'rgba(37,99,235,0.18)' : '#EFF6FF' }]}>
                      <MaterialCommunityIcons
                        name="account-check-outline"
                        size={19}
                        color="#2563EB"
                      />
                    </View>
                    <View style={styles.rowTextWrap}>
                      <Text style={[styles.rowTitle, dark && dl.rowTitle]}>{t('محادثاتي')}</Text>
                      <Text style={[styles.rowSub, dark && dl.rowSub]}>
                        {isMine ? t('هذه المحادثة مسندة إليك حالياً') : t('استلام المحادثة وإضافتها لقسم محادثاتي')}
                      </Text>
                    </View>
                    {busyListId === 'mine' ? (
                      <ActivityIndicator size="small" color={Colors.primary} />
                    ) : (
                      <View style={[styles.checkbox, dark && dl.checkbox, isMine && styles.checkboxChecked]}>
                        {isMine && <Ionicons name="checkmark" size={14} color="#FFFFFF" />}
                      </View>
                    )}
                  </TouchableOpacity>
                )}

                {!isAgent && onToggleArchive && (
                  <TouchableOpacity
                    style={[styles.listRow, dark && dl.listRow]}
                    onPress={() => onToggleArchive(singleConv)}
                    activeOpacity={0.7}
                  >
                    <View style={[styles.iconCircle, { backgroundColor: dark ? ChatDark.surfaceAlt : '#F3F4F6' }]}>
                      <MaterialCommunityIcons
                        name="archive-outline"
                        size={18}
                        color="#4B5563"
                      />
                    </View>
                    <View style={styles.rowTextWrap}>
                      <Text style={[styles.rowTitle, dark && dl.rowTitle]}>{t('المؤرشفة')}</Text>
                      <Text style={[styles.rowSub, dark && dl.rowSub]}>{t('نقل المحادثة إلى صندوق الأرشيف')}</Text>
                    </View>
                    <View style={[styles.checkbox, dark && dl.checkbox, isArchived && styles.checkboxChecked]}>
                      {isArchived && <Ionicons name="checkmark" size={14} color="#FFFFFF" />}
                    </View>
                  </TouchableOpacity>
                )}
              </View>
            )}

            <View style={styles.section}>
              <View style={styles.sectionHeaderRow}>
                <Text style={[styles.sectionTitle, dark && dl.sectionTitle]}>{t('القوائم المخصصة (متزامنة مع الويب)')}</Text>
                {!showCreateBox && (
                  <TouchableOpacity
                    style={[styles.addSmallBtn, dark && dl.addSmallBtn]}
                    onPress={() => setShowCreateBox(true)}
                  >
                    <Ionicons name="add" size={16} color={dark ? '#00A884' : Colors.primaryDark} />
                    <Text style={[styles.addSmallBtnText, dark && dl.addSmallBtnText]}>{t('قائمة جديدة')}</Text>
                  </TouchableOpacity>
                )}
              </View>

              {showCreateBox && (
                <View style={[styles.createCard, dark && dl.createCard]}>
                  <Text style={[styles.createLabel, dark && dl.createLabel]}>{t('اسم القائمة الجديدة:')}</Text>
                  <View style={styles.createInputRow}>
                    <TextInput
                      style={[styles.createInput, dark && dl.createInput]}
                      placeholder={t('مثال: عملاء VIP، متابعة اليوم...')}
                      placeholderTextColor={dark ? ChatDark.meta : '#8696A0'}
                      value={newListName}
                      onChangeText={setNewListName}
                      textAlign={isRTL() ? 'right' : 'left'}
                      autoFocus={initialCreateOnly}
                      onSubmitEditing={handleCreate}
                    />
                    <TouchableOpacity
                      style={[
                        styles.createSubmitBtn,
                        (!newListName.trim() || creating) && styles.createSubmitBtnDisabled,
                      ]}
                      onPress={handleCreate}
                      disabled={!newListName.trim() || creating}
                    >
                      {creating ? (
                        <ActivityIndicator size="small" color="#FFFFFF" />
                      ) : (
                        <Text style={styles.createSubmitText}>{t('إنشاء')}</Text>
                      )}
                    </TouchableOpacity>
                  </View>
                  <Text style={[styles.createLabel, dark && dl.createLabel]}>{t('لون التاج (اختياري):')}</Text>
                  <View style={styles.swatchRow}>
                    <TouchableOpacity
                      style={[styles.swatch, styles.swatchNone, dark && dl.swatchNone, !newListColor && styles.swatchSelected]}
                      onPress={() => setNewListColor(null)}
                    >
                      {!newListColor && <Ionicons name="checkmark" size={13} color={dark ? ChatDark.meta : '#667781'} />}
                    </TouchableOpacity>
                    {LIST_COLORS.map((c) => (
                      <TouchableOpacity
                        key={c}
                        style={[
                          styles.swatch,
                          { backgroundColor: c },
                          newListColor === c && (dark ? dl.swatchSelected : styles.swatchSelected),
                        ]}
                        onPress={() => setNewListColor(c)}
                      >
                        {newListColor === c && (
                          <Ionicons name="checkmark" size={13} color="#FFFFFF" />
                        )}
                      </TouchableOpacity>
                    ))}
                  </View>
                </View>
              )}

              {customLists.length === 0 ? (
                <View style={styles.emptyListsBox}>
                  <MaterialCommunityIcons name="playlist-star" size={32} color={dark ? ChatDark.meta : '#8696A0'} />
                  <Text style={[styles.emptyListsText, dark && dl.emptyListsText]}>
                    {t('لا توجد قوائم مخصصة بعد. أنشئ قائمة بالأعلى لتظهر هنا وفي نسخة الويب تلقائياً.')}
                  </Text>
                </View>
              ) : (
                customLists.map((list) => {
                  const allIncluded =
                    convIds.length > 0 &&
                    convIds.every((id) => list.conversation_ids?.includes(id));
                  const isBusy = busyListId === list.id;
                  const listColor = list.color || null;

                  return (
                    <View key={list.id}>
                      <TouchableOpacity
                        style={[styles.listRow, dark && dl.listRow]}
                        disabled={isBusy || convIds.length === 0}
                        onPress={async () => {
                          if (convIds.length === 0) return;
                          setBusyListId(list.id);
                          try {
                            await onToggleListMember(list, convIds, !allIncluded);
                          } finally {
                            setBusyListId(null);
                          }
                        }}
                        onLongPress={
                          onSetListColor
                            ? () =>
                                setColorEditListId((prev) =>
                                  prev === list.id ? null : list.id
                                )
                            : undefined
                        }
                        activeOpacity={0.7}
                      >
                        <TouchableOpacity
                          style={[
                            styles.iconCircle,
                            listColor
                              ? { backgroundColor: listColor }
                              : { backgroundColor: dark ? 'rgba(124,58,237,0.18)' : '#F3E8FF' },
                          ]}
                          onPress={
                            onSetListColor
                              ? () =>
                                  setColorEditListId((prev) =>
                                    prev === list.id ? null : list.id
                                  )
                              : undefined
                          }
                          disabled={!onSetListColor}
                        >
                          <MaterialCommunityIcons
                            name="format-list-bulleted"
                            size={18}
                            color={listColor ? '#FFFFFF' : dark ? '#A78BFA' : '#7C3AED'}
                          />
                        </TouchableOpacity>
                        <View style={styles.rowTextWrap}>
                          <Text style={[styles.rowTitle, dark && dl.rowTitle]}>{list.name}</Text>
                          <Text style={[styles.rowSub, dark && dl.rowSub]}>
                            {list.conversation_ids?.length || 0} {t('محادثة')}
                          </Text>
                        </View>

                        <TouchableOpacity
                          onPress={() => confirmDelete(list)}
                          style={styles.deleteListBtn}
                          hitSlop={8}
                        >
                          <Ionicons name="trash-outline" size={16} color={dark ? ChatDark.meta : '#94A3B8'} />
                        </TouchableOpacity>

                        {convIds.length > 0 && (
                          isBusy ? (
                            <ActivityIndicator size="small" color={Colors.primary} />
                          ) : (
                            <View style={[styles.checkbox, dark && dl.checkbox, allIncluded && styles.checkboxChecked]}>
                              {allIncluded && <Ionicons name="checkmark" size={14} color="#FFFFFF" />}
                            </View>
                          )
                        )}
                      </TouchableOpacity>

                      {onSetListColor && colorEditListId === list.id && (
                        <View style={[styles.inlineSwatchRow, dark && dl.inlineSwatchRow]}>
                          <TouchableOpacity
                            style={[styles.swatch, styles.swatchNone, dark && dl.swatchNone, !listColor && styles.swatchSelected]}
                            onPress={async () => {
                              await onSetListColor(list, null);
                              setColorEditListId(null);
                            }}
                          >
                            <MaterialCommunityIcons name="format-color-fill" size={12} color={dark ? ChatDark.meta : '#94A3B8'} />
                          </TouchableOpacity>
                          {LIST_COLORS.map((c) => (
                            <TouchableOpacity
                              key={c}
                              style={[
                                styles.swatch,
                                { backgroundColor: c },
                                listColor === c && (dark ? dl.swatchSelected : styles.swatchSelected),
                              ]}
                              onPress={async () => {
                                await onSetListColor(list, c);
                                setColorEditListId(null);
                              }}
                            >
                              {listColor === c && (
                                <Ionicons name="checkmark" size={13} color="#FFFFFF" />
                              )}
                            </TouchableOpacity>
                          ))}
                        </View>
                      )}
                    </View>
                  );
                })
              )}
            </View>
          </ScrollView>
        </View>
      </KeyboardSafeView>
    </Modal>
  );
};

const baseStyles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(11, 20, 26, 0.52)',
    justifyContent: 'flex-end',
  },
  backdropDismiss: {
    flex: 1,
  },
  sheet: {
    backgroundColor: '#FFFFFF',
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    paddingTop: 8,
    maxHeight: '84%',
  },
  handle: {
    width: 38,
    height: 4,
    borderRadius: 2,
    backgroundColor: '#D1D7DB',
    alignSelf: 'center',
    marginBottom: 8,
  },
  header: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingBottom: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#E9EDEF',
  },
  headerTextWrap: {
    flex: 1,
    alignItems: 'flex-end',
  },
  title: {
    fontSize: 16,
    fontWeight: '800',
    color: '#111B21',
    textAlign: 'right',
  },
  subtitle: {
    fontSize: 12,
    color: '#667781',
    marginTop: 2,
    textAlign: 'right',
  },
  closeBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: '#F0F2F5',
    alignItems: 'center',
    justifyContent: 'center',
  },
  scroll: {
    maxHeight: 480,
  },
  scrollContent: {
    paddingHorizontal: 16,
    paddingVertical: 10,
    gap: 14,
  },
  section: {
    gap: 6,
  },
  sectionHeaderRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 4,
  },
  sectionTitle: {
    fontSize: 12,
    fontWeight: '800',
    color: '#667781',
    textAlign: 'right',
    marginBottom: 2,
  },
  addSmallBtn: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    backgroundColor: '#E8F8F5',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 12,
    gap: 3,
  },
  addSmallBtnText: {
    fontSize: 11.5,
    fontWeight: '700',
    color: Colors.primaryDark,
  },
  createCard: {
    backgroundColor: '#F8FAFB',
    borderRadius: 14,
    padding: 12,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    marginBottom: 6,
  },
  createLabel: {
    fontSize: 12,
    fontWeight: '700',
    color: '#111B21',
    textAlign: 'right',
    marginBottom: 6,
  },
  createInputRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 8,
  },
  createInput: {
    flex: 1,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    fontSize: 13.5,
    color: '#111B21',
  },
  createSubmitBtn: {
    backgroundColor: Colors.primary,
    paddingHorizontal: 16,
    height: 40,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  createSubmitBtnDisabled: {
    opacity: 0.45,
  },
  createSubmitText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '800',
  },
  listRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    paddingVertical: 9,
    paddingHorizontal: 10,
    borderRadius: 12,
    backgroundColor: '#F8FAFB',
    borderWidth: 1,
    borderColor: '#F0F2F5',
    gap: 10,
  },
  listRowStatic: {
    opacity: 0.9,
  },
  iconCircle: {
    width: 36,
    height: 36,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rowTextWrap: {
    flex: 1,
    alignItems: 'flex-end',
  },
  rowTitle: {
    fontSize: 13.5,
    fontWeight: '700',
    color: '#111B21',
    textAlign: 'right',
  },
  rowSub: {
    fontSize: 11,
    color: '#667781',
    marginTop: 1,
    textAlign: 'right',
  },
  badgeChip: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 8,
  },
  badgeChipText: {
    fontSize: 10.5,
    fontWeight: '700',
  },
  checkbox: {
    width: 22,
    height: 22,
    borderRadius: 6,
    borderWidth: 2,
    borderColor: '#CBD5E1',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#FFFFFF',
  },
  checkboxChecked: {
    backgroundColor: Colors.primary,
    borderColor: Colors.primary,
  },
  deleteListBtn: {
    padding: 4,
  },
  swatchRow: {
    flexDirection: 'row-reverse',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 2,
  },
  inlineSwatchRow: {
    flexDirection: 'row-reverse',
    flexWrap: 'wrap',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 8,
    backgroundColor: '#F8FAFB',
    borderRadius: 10,
    marginTop: -4,
    marginBottom: 2,
  },
  swatch: {
    width: 26,
    height: 26,
    borderRadius: 13,
    alignItems: 'center',
    justifyContent: 'center',
  },
  swatchNone: {
    backgroundColor: '#E2E8F0',
  },
  swatchSelected: {
    borderWidth: 2.5,
    borderColor: '#111B21',
  },
  emptyListsBox: {
    alignItems: 'center',
    paddingVertical: 18,
    paddingHorizontal: 16,
    gap: 6,
  },
  emptyListsText: {
    fontSize: 12,
    color: '#667781',
    textAlign: 'center',
    lineHeight: 18,
  },
});


// «الوضع الداكن»
const baseDl = StyleSheet.create({
  sheet: { backgroundColor: ChatDark.surface },
  handle: { backgroundColor: ChatDark.hairline },
  header: { borderBottomColor: ChatDark.hairline },
  title: { color: ChatDark.text },
  subtitle: { color: ChatDark.textSub },
  closeBtn: { backgroundColor: ChatDark.surfaceAlt },
  sectionTitle: { color: ChatDark.textSub },
  listRow: { backgroundColor: ChatDark.insetBg, borderColor: ChatDark.hairline },
  rowTitle: { color: ChatDark.text },
  rowSub: { color: ChatDark.textSub },
  addSmallBtn: { backgroundColor: 'rgba(0,168,132,0.16)' },
  addSmallBtnText: { color: '#00A884' },
  createCard: { backgroundColor: ChatDark.insetBg, borderColor: ChatDark.hairline },
  createLabel: { color: ChatDark.text },
  createInput: { backgroundColor: ChatDark.surface, borderColor: ChatDark.hairline, color: ChatDark.text },
  checkbox: { borderColor: ChatDark.hairline, backgroundColor: ChatDark.surface },
  swatchNone: { backgroundColor: ChatDark.surfaceAlt },
  swatchSelected: { borderColor: ChatDark.text },
  inlineSwatchRow: { backgroundColor: ChatDark.insetBg },
  emptyListsText: { color: ChatDark.textSub },
});
