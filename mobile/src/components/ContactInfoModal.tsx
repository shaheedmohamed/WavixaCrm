import React, { useEffect, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Modal,
  TouchableOpacity,
  ScrollView,
  TextInput,
  Alert,
  ActivityIndicator,
  Dimensions,
  Linking,
  Share,
} from 'react-native';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons, MaterialCommunityIcons, FontAwesome5 } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as ImagePicker from 'expo-image-picker';
import * as Clipboard from 'expo-clipboard';
import { Conversation, Message, GroupMembersResponse, GroupMember } from '../types/crm';
import { Config } from '../constants/config';
import { ChatAvatar } from './ChatAvatar';
import { ZoomableImage } from './ZoomableImage';
import { KeyboardSafeView } from './KeyboardSafeView';
import { chatService } from '../services/chatService';
import { useAuth } from '../context/AuthContext';
import { avatarSrc, mediaSrc } from '../services/media';
import { Colors, ChatDark } from '../constants/theme';
import { useDarkMode } from '../hooks/useDarkMode';
import { dirIcon, t, tf, useDirStyles } from '../services/i18n';
import { requestOpenUrl } from '../services/linkConfirm';

interface ContactInfoModalProps {
  visible: boolean;
  conversation: Conversation;
  onClose: () => void;
  onViewMedia: (message: Message) => void;
  onWallpaperChanged?: () => void;
  onContactRenamed?: (newName: string) => void;
}

export const ContactInfoModal: React.FC<ContactInfoModalProps> = ({
  visible,
  conversation,
  onClose,
  onViewMedia,
  onWallpaperChanged,
  onContactRenamed,
}) => {
  const dl = useDirStyles(baseDl);
  const styles = useDirStyles(baseStyles);
  const { token } = useAuth();
  const dark = useDarkMode();
  const insets = useSafeAreaInsets();
  const [mediaItems, setMediaItems] = useState<Message[]>([]);
  const [loadingMedia, setLoadingMedia] = useState(false);
  const [mediaTab, setMediaTab] = useState<'media' | 'links'>('media');
  const [linkItems, setLinkItems] = useState<Message[]>([]);
  const [loadingLinks, setLoadingLinks] = useState(false);
  const linksLoadedRef = React.useRef(false);
  const [isEditingName, setIsEditingName] = useState(false);
  const [editNameText, setEditNameText] = useState(
    conversation.contact_name || conversation.contact_phone || ''
  );
  const [savingName, setSavingName] = useState(false);
  const [avatarViewerOpen, setAvatarViewerOpen] = useState(false);
  const [groupInfo, setGroupInfo] = useState<GroupMembersResponse | null>(null);
  const [loadingMembers, setLoadingMembers] = useState(false);
  const isGroup = Boolean(conversation.contact_jid?.includes('@g.us'));

  const fullAvatarUri = avatarSrc(conversation, token, false);
  const downloadAvatarUri = avatarSrc(conversation, token, true);

  const loadMedia = React.useCallback(async () => {
    setLoadingMedia(true);
    try {
      const res = await chatService.getConversationMedia(conversation.id, 60);
      if (res && res.success && res.media) {
        setMediaItems(res.media);
      }
    } catch {
    } finally {
      setLoadingMedia(false);
    }
  }, [conversation.id]);

  const loadLinks = React.useCallback(async () => {
    setLoadingLinks(true);
    try {
      const res = await chatService.getConversationMedia(conversation.id, 120, 'links');
      if (res && res.success && res.media) {
        setLinkItems(res.media);
      }
    } catch {
    } finally {
      setLoadingLinks(false);
    }
  }, [conversation.id]);

  useEffect(() => {
    if (!visible) return;
    Promise.resolve().then(() => {
      linksLoadedRef.current = false;
      setMediaTab('media');
      setEditNameText(conversation.contact_name || conversation.contact_phone || '');
      setIsEditingName(false);
      setAvatarViewerOpen(false);
      loadMedia();
      if (isGroup) {
        setLoadingMembers(true);
        setGroupInfo(null);
        chatService
          .getGroupMembers(conversation.id)
          .then((res) => {
            if (res && res.success) setGroupInfo(res);
          })
          .catch(() => {})
          .finally(() => setLoadingMembers(false));
      }
    });
  }, [visible, conversation.id, conversation.contact_name, conversation.contact_phone, loadMedia, isGroup]);

  const handleSaveName = async () => {
    const trimmed = editNameText.trim();
    if (!trimmed) return;
    setSavingName(true);
    try {
      const res = await chatService.renameConversation(conversation.id, trimmed);
      if (res && res.success) {
        setIsEditingName(false);
        onContactRenamed?.(trimmed);
      } else {
        Alert.alert(t('خطأ'), res?.message || t('تعذر تعديل الاسم'));
      }
    } catch (err: any) {
      Alert.alert(t('خطأ'), err.response?.data?.message || t('تعذر تعديل الاسم'));
    } finally {
      setSavingName(false);
    }
  };

  const handlePickWallpaper = async (forAllChats: boolean) => {
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      quality: 0.85,
    });
    if (!result.canceled && result.assets?.[0]?.uri) {
      const uri = result.assets[0].uri;
      if (forAllChats) {
        await AsyncStorage.setItem('default_chat_wallpaper', uri);
        Alert.alert(t('تم التغيير'), t('تم تعيين خلفية جديدة لجميع المحادثات بنجاح'));
      } else {
        await AsyncStorage.setItem(`chat_wallpaper_${conversation.id}`, uri);
        Alert.alert(t('تم التغيير'), t('تم تعيين خلفية جديدة لهذه المحادثة بنجاح'));
      }
      onWallpaperChanged?.();
    }
  };

  const handleResetWallpaper = async () => {
    await AsyncStorage.removeItem(`chat_wallpaper_${conversation.id}`);
    await AsyncStorage.removeItem('default_chat_wallpaper');
    Alert.alert(t('تمت الاستعادة'), t('تمت استعادة الخلفية الافتراضية المزخرفة بنجاح'));
    onWallpaperChanged?.();
  };

  const handleOpenAvatar = () => {
    if (!fullAvatarUri) {
      Alert.alert(t('الصورة الشخصية'), t('لا توجد صورة شخصية متاحة لجهة الاتصال هذه حالياً'));
      return;
    }
    setAvatarViewerOpen(true);
  };

  const handleDownloadAvatar = async () => {
    const target = downloadAvatarUri || fullAvatarUri;
    if (!target) return;
    try {
      await Linking.openURL(target);
    } catch {
      Alert.alert(t('تنبيه'), t('تعذر بدء تحميل الصورة'));
    }
  };

  const handleShareAvatar = async () => {
    if (!fullAvatarUri) return;
    try {
      await Share.share({
        message: displayName,
        url: fullAvatarUri,
      });
    } catch {}
  };

  const displayName = conversation.contact_name || conversation.contact_phone || t('جهة الاتصال');
  const displayPhone = conversation.contact_phone ? `+${conversation.contact_phone}` : '';
  const sessionLabel = conversation.session?.device_name || tf('جهاز #{}', conversation.session_id);

  const copyPhone = async () => {
    if (!displayPhone) return;
    await Clipboard.setStringAsync(displayPhone).catch(() => {});
    Alert.alert(t('تم'), t('اتنسخ الرقم'));
  };

  return (
    <Modal
      visible={visible}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={onClose}
    >
      <KeyboardSafeView style={[styles.container, dark && dl.container]}>
        <LinearGradient
          colors={[Colors.primaryMuted, Colors.headerBg, Colors.headerBgDark]}
          start={{ x: 0.15, y: 0 }}
          end={{ x: 0.9, y: 1 }}
          style={[styles.header, { paddingTop: Math.max(insets.top + 6, 14) }]}
        >
          <TouchableOpacity onPress={onClose} style={styles.closeBtn} hitSlop={10}>
            <Ionicons name={dirIcon('arrow-forward', 'arrow-back')} size={24} color="#FFFFFF" />
          </TouchableOpacity>
          <Text style={styles.headerTitle}>{t('معلومات جهة الاتصال')}</Text>
          <View style={{ width: 32 }} />
        </LinearGradient>

        <ScrollView
          contentContainerStyle={styles.scrollContent}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
        >
          {/* ── Hero card: avatar + name + phone + device ── */}
          <View style={[styles.card, dark && dl.card, styles.heroCard]}>
            <TouchableOpacity
              style={styles.avatarTouchWrap}
              onPress={handleOpenAvatar}
              activeOpacity={0.85}
            >
              <View style={styles.avatarWrap}>
                <ChatAvatar
                  conversation={conversation}
                  title={displayName}
                  size={64}
                  dark={dark}
                />
              </View>
              {fullAvatarUri ? (
                <View style={[styles.zoomHintBadge, dark && dl.zoomHintBadge]}>
                  <Ionicons name="expand-outline" size={9} color="#FFFFFF" />
                </View>
              ) : null}
            </TouchableOpacity>

            {isEditingName ? (
              <View style={styles.nameEditRow}>
                <TextInput
                  style={[styles.nameInput, dark && dl.nameInput]}
                  value={editNameText}
                  onChangeText={setEditNameText}
                  autoFocus
                  placeholder={t('اسم جهة الاتصال')}
                  placeholderTextColor={dark ? ChatDark.meta : '#8696A0'}
                />
                <TouchableOpacity
                  onPress={handleSaveName}
                  style={styles.saveNameBtn}
                  disabled={savingName}
                >
                  {savingName ? (
                    <ActivityIndicator size="small" color="#FFFFFF" />
                  ) : (
                    <Ionicons name="checkmark" size={17} color="#FFFFFF" />
                  )}
                </TouchableOpacity>
                <TouchableOpacity
                  onPress={() => setIsEditingName(false)}
                  style={[styles.cancelNameBtn, dark && dl.cancelNameBtn]}
                >
                  <Ionicons name="close" size={17} color={dark ? ChatDark.meta : '#667781'} />
                </TouchableOpacity>
              </View>
            ) : (
              <TouchableOpacity
                style={styles.nameRow}
                onPress={() => setIsEditingName(true)}
                activeOpacity={0.7}
              >
                <Text style={[styles.contactName, dark && dl.contactName]} numberOfLines={1}>{displayName}</Text>
                <MaterialCommunityIcons name="pencil-outline" size={15} color={dark ? ChatDark.meta : '#8696A0'} />
              </TouchableOpacity>
            )}

            {displayPhone ? (
              <View style={styles.phoneRow}>
                <TouchableOpacity
                  onLongPress={copyPhone}
                  delayLongPress={350}
                  activeOpacity={0.7}
                  hitSlop={6}
                >
                  <Text style={[styles.contactPhone, dark && dl.contactPhone]}>{displayPhone}</Text>
                </TouchableOpacity>
                <TouchableOpacity onPress={copyPhone} hitSlop={10} style={styles.copyPhoneBtn}>
                  <Ionicons name="copy-outline" size={12} color={dark ? '#00A884' : '#008069'} />
                </TouchableOpacity>
              </View>
            ) : null}

            <View style={[styles.sessionBadge, dark && dl.sessionBadge]}>
              <Ionicons name="phone-portrait-outline" size={11} color={dark ? '#00A884' : '#008069'} />
              <Text style={[styles.sessionText, dark && dl.sessionText]}>{t('عبر:')} {sessionLabel}</Text>
            </View>

            {fullAvatarUri ? (
              <Text style={[styles.tapToZoomHint, dark && dl.tapToZoomHint]}>{t('اضغط على الصورة لتكبيرها أو حفظها')}</Text>
            ) : null}
          </View>

          <View style={[styles.card, dark && dl.card]}>
            <View style={styles.cardHeader}>
              <View style={styles.cardTitleWrap}>
                <View style={styles.cardTitleIcon}>
                  <Ionicons name="images-outline" size={13} color={dark ? '#00A884' : '#008069'} />
                </View>
                <Text style={[styles.cardTitle, dark && dl.cardTitle]}>{t('الوسائط واللينكات')}</Text>
              </View>
              <View style={[styles.countPill, dark && dl.countPill]}>
                <Text style={[styles.countPillText, dark && dl.countPillText]}>
                  {mediaTab === 'media' ? mediaItems.length : linkItems.length}
                </Text>
              </View>
            </View>

            <View style={[styles.segTrack, dark && dl.segTrack]}>
              {(['media', 'links'] as const).map((tab) => (
                <TouchableOpacity
                  key={tab}
                  style={[styles.segBtn, mediaTab === tab && (dark ? dl.segBtnActive : styles.segBtnActive)]}
                  onPress={() => {
                    setMediaTab(tab);
                    if (tab === 'links' && !linksLoadedRef.current) {
                      linksLoadedRef.current = true;
                      loadLinks();
                    }
                  }}
                  activeOpacity={0.8}
                >
                  <Text style={[styles.segText, dark && dl.segText, mediaTab === tab && (dark ? dl.segTextActive : styles.segTextActive)]}>
                    {tab === 'media' ? t('وسائط') : t('لينكات')}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>

            {mediaTab === 'links' ? (
              loadingLinks ? (
                <View style={styles.mediaLoadingWrap}>
                  <ActivityIndicator size="small" color="#00A884" />
                  <Text style={[styles.mediaLoadingText, dark && dl.mediaLoadingText]}>{t('جاري تحميل اللينكات...')}</Text>
                </View>
              ) : linkItems.length === 0 ? (
                <Text style={[styles.noMediaText, dark && dl.noMediaText]}>{t('لا توجد لينكات مشاركة في هذه المحادثة')}</Text>
              ) : (
                <View>
                  {linkItems.map((m, idx) => {
                    const url = (m.message || '').match(/https?:\/\/\S+/)?.[0] || '';
                    return (
                      <TouchableOpacity
                        key={`link-${m.id}-${idx}`}
                        style={[styles.linkRow, dark && dl.linkRow]}
                        onPress={() => url && requestOpenUrl(url)}
                        activeOpacity={0.7}
                      >
                        <View style={[styles.linkIconWrap, dark && dl.linkIconWrap]}>
                          <Ionicons name="link-outline" size={13} color="#0EA5E9" />
                        </View>
                        <View style={{ flex: 1 }}>
                          <Text style={[styles.linkUrl, dark && dl.linkUrl]} numberOfLines={1}>{url}</Text>
                          <Text style={[styles.linkBody, dark && dl.linkBody]} numberOfLines={1}>{m.message}</Text>
                        </View>
                        <Ionicons name="open-outline" size={12} color={dark ? ChatDark.meta : '#9AA7AD'} />
                      </TouchableOpacity>
                    );
                  })}
                </View>
              )
            ) : loadingMedia ? (
              <View style={styles.mediaLoadingWrap}>
                <ActivityIndicator size="small" color="#00A884" />
                <Text style={[styles.mediaLoadingText, dark && dl.mediaLoadingText]}>{t('جاري تحميل الوسائط...')}</Text>
              </View>
            ) : mediaItems.length === 0 ? (
              <Text style={[styles.noMediaText, dark && dl.noMediaText]}>{t('لا توجد وسائط مشاركة في هذه المحادثة')}</Text>
            ) : (
              <View style={styles.mediaGrid}>
                {mediaItems.map((m, idx) => {
                  const mUri = mediaSrc(m, token);
                  const isImg = m.message_type === 'image' || m.message_type === 'sticker';
                  const isVid = m.message_type === 'video';
                  const isAud = m.message_type === 'audio' || m.message_type === 'voice';

                  return (
                    <TouchableOpacity
                      key={`${m.id}-${idx}`}
                      style={[styles.mediaCell, dark && dl.mediaCell]}
                      onPress={() => onViewMedia(m)}
                      activeOpacity={0.8}
                    >
                      {isImg && mUri ? (
                        <Image source={{ uri: mUri }} style={styles.cellImage} contentFit="cover" />
                      ) : isVid ? (
                        <View style={[styles.cellPlaceholder, { backgroundColor: dark ? ChatDark.surfaceAlt : '#E9EDEF' }]}>
                          <Ionicons name="videocam" size={20} color="#00A884" />
                          <Text style={[styles.cellDocLabel, dark && dl.cellDocLabel]}>{t('فيديو')}</Text>
                        </View>
                      ) : isAud ? (
                        <View style={[styles.cellPlaceholder, { backgroundColor: dark ? ChatDark.surfaceAlt : '#E9EDEF' }]}>
                          <Ionicons name="musical-notes" size={20} color="#A78BFA" />
                          <Text style={[styles.cellAudioLabel, dark && dl.cellAudioLabel]}>{t('صوت')}</Text>
                        </View>
                      ) : (
                        <View style={[styles.cellPlaceholder, { backgroundColor: dark ? ChatDark.surfaceAlt : '#E9EDEF' }]}>
                          <FontAwesome5 name="file-alt" size={18} color="#00A884" />
                          <Text style={[styles.cellDocLabel, dark && dl.cellDocLabel]} numberOfLines={1}>
                            {m.media_mime_type?.split('/')[1]?.toUpperCase() || t('ملف')}
                          </Text>
                        </View>
                      )}
                    </TouchableOpacity>
                  );
                })}
              </View>
            )}
          </View>

          {isGroup ? (
            <View style={[styles.card, dark && dl.card]}>
              <View style={styles.cardHeader}>
                <View style={styles.cardTitleWrap}>
                  <View style={styles.cardTitleIcon}>
                    <Ionicons name="people-outline" size={13} color={dark ? '#00A884' : '#008069'} />
                  </View>
                  <Text style={[styles.cardTitle, dark && dl.cardTitle]}>{t('أعضاء الجروب')}</Text>
                </View>
                <View style={[styles.countPill, dark && dl.countPill]}>
                  <Text style={[styles.countPillText, dark && dl.countPillText]}>
                    {groupInfo?.members?.length ?? (loadingMembers ? '…' : 0)}
                  </Text>
                </View>
              </View>

              {loadingMembers ? (
                <View style={styles.mediaLoadingWrap}>
                  <ActivityIndicator size="small" color="#00A884" />
                  <Text style={[styles.mediaLoadingText, dark && dl.mediaLoadingText]}>{t('جاري تحميل الأعضاء...')}</Text>
                </View>
              ) : !groupInfo || groupInfo.members.length === 0 ? (
                <Text style={[styles.noMediaText, dark && dl.noMediaText]}>{t('تعذر تحميل قائمة الأعضاء')}</Text>
              ) : (
                <View>
                  {groupInfo.members.map((m, idx) => (
                    <MemberRow
                      key={m.jid || idx}
                      member={m}
                      sessionId={conversation.session_id}
                      token={token}
                      dark={dark}
                      isLast={idx === groupInfo.members.length - 1}
                    />
                  ))}
                  {groupInfo.past?.length ? (
                    <Text style={[styles.pastMembersLine, dark && dl.pastMembersLine]}>
                      {groupInfo.past.length} {t('غادر أو أُزيل من الجروب')}
                    </Text>
                  ) : null}
                </View>
              )}
            </View>
          ) : null}

          <View style={[styles.card, dark && dl.card]}>
            <View style={styles.cardHeader}>
              <View style={styles.cardTitleWrap}>
                <View style={styles.cardTitleIcon}>
                  <Ionicons name="color-palette-outline" size={13} color={dark ? '#00A884' : '#008069'} />
                </View>
                <Text style={[styles.cardTitle, dark && dl.cardTitle]}>{t('خلفية المحادثة')}</Text>
              </View>
            </View>

            <TouchableOpacity
              style={[styles.prefRow, styles.prefRowBorder, dark && dl.prefRowBorder]}
              onPress={() => handlePickWallpaper(false)}
              activeOpacity={0.7}
            >
              <View style={styles.prefIconWrap}>
                <MaterialCommunityIcons name="image-plus" size={15} color={dark ? '#00A884' : '#008069'} />
              </View>
              <Text style={[styles.prefText, dark && dl.prefText]}>{t('خلفية لهذا الشات فقط')}</Text>
              <Ionicons name={dirIcon('chevron-back', 'chevron-forward')} size={14} color={dark ? ChatDark.meta : '#9AA7AD'} />
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.prefRow, styles.prefRowBorder, dark && dl.prefRowBorder]}
              onPress={() => handlePickWallpaper(true)}
              activeOpacity={0.7}
            >
              <View style={styles.prefIconWrap}>
                <MaterialCommunityIcons name="image-multiple" size={15} color={dark ? '#00A884' : '#008069'} />
              </View>
              <Text style={[styles.prefText, dark && dl.prefText]}>{t('خلفية لكل المحادثات')}</Text>
              <Ionicons name={dirIcon('chevron-back', 'chevron-forward')} size={16} color={dark ? ChatDark.meta : '#9AA7AD'} />
            </TouchableOpacity>

            <TouchableOpacity
              style={styles.prefRow}
              onPress={handleResetWallpaper}
              activeOpacity={0.7}
            >
              <View style={[styles.prefIconWrap, styles.prefIconWrapDanger]}>
                <MaterialCommunityIcons name="restore" size={15} color="#EF4444" />
              </View>
              <Text style={[styles.prefText, { color: '#EF4444' }]}>{t('استعادة الخلفية الافتراضية')}</Text>
            </TouchableOpacity>
          </View>
        </ScrollView>

        <Modal
          visible={avatarViewerOpen}
          animationType="fade"
          statusBarTranslucent
          onRequestClose={() => setAvatarViewerOpen(false)}
        >
          <View style={styles.viewerRoot}>
            <View style={[styles.viewerHeader, { paddingTop: Math.max(insets.top + 8, 20) }]}>
              <View style={styles.viewerRightGroup}>
                <TouchableOpacity
                  onPress={() => setAvatarViewerOpen(false)}
                  style={styles.viewerIconBtn}
                  hitSlop={10}
                >
                  <Ionicons name={dirIcon('arrow-forward', 'arrow-back')} size={23} color="#FFFFFF" />
                </TouchableOpacity>
                <View style={styles.viewerTitleWrap}>
                  <Text style={styles.viewerTitle} numberOfLines={1}>
                    {displayName}
                  </Text>
                  {displayPhone ? (
                    <Text style={styles.viewerSub}>{displayPhone}</Text>
                  ) : null}
                </View>
              </View>

              <View style={styles.viewerLeftActions}>
                <TouchableOpacity
                  onPress={handleDownloadAvatar}
                  style={styles.downloadPillBtn}
                  activeOpacity={0.8}
                >
                  <Ionicons name="download-outline" size={18} color="#FFFFFF" />
                  <Text style={styles.downloadPillText}>{t('حفظ')}</Text>
                </TouchableOpacity>

                <TouchableOpacity
                  onPress={handleShareAvatar}
                  style={styles.viewerIconBtn}
                  hitSlop={8}
                >
                  <Ionicons name="share-social-outline" size={20} color="#FFFFFF" />
                </TouchableOpacity>
              </View>
            </View>

            <View style={styles.viewerStage}>
              {fullAvatarUri ? <ZoomableImage uri={fullAvatarUri} showControls /> : null}
            </View>
          </View>
        </Modal>
      </KeyboardSafeView>
    </Modal>
  );
};

const MEMBER_COLORS = ['#00A884', '#1F70C1', '#D63384', '#D97706', '#7C3AED', '#0D9488', '#EA580C'];

const MemberRow: React.FC<{
  member: GroupMember;
  sessionId: number | string | undefined;
  token?: string | null;
  dark?: boolean;
  isLast?: boolean;
}> = ({ member, sessionId, token, dark, isLast }) => {
  const dl = useDirStyles(baseDl);
  const styles = useDirStyles(baseStyles);
  const [avatarFailed, setAvatarFailed] = useState(false);
  const avatarUri =
    member.jid && sessionId && token
      ? Config.getSenderAvatarUrl(sessionId, member.jid, token)
      : null;
  const label = member.name || (member.phone ? `+${member.phone}` : t('عضو'));
  const color =
    MEMBER_COLORS[
      Math.abs((member.jid || '').split('').reduce((a, c) => a + c.charCodeAt(0), 0)) %
        MEMBER_COLORS.length
    ];
  return (
    <View style={[styles.memberRow, !isLast && (dark ? dl.memberRowBorder : styles.memberRowBorder)]}>
      <View style={[styles.memberAvatar, { backgroundColor: color }]}>
        <Text style={styles.memberAvatarText}>{(label || t('ع')).slice(0, 1).toUpperCase()}</Text>
        {avatarUri && !avatarFailed ? (
          <Image
            source={{ uri: avatarUri }}
            style={StyleSheet.absoluteFill}
            onError={() => setAvatarFailed(true)}
          />
        ) : null}
      </View>
      <View style={styles.memberTextWrap}>
        <Text style={[styles.memberName, dark && dl.memberName]} numberOfLines={1}>
          {label}
        </Text>
        {member.name && member.phone ? (
          <Text style={[styles.memberPhone, dark && dl.memberPhone]} numberOfLines={1}>
            +{member.phone}
          </Text>
        ) : null}
      </View>
      {member.superadmin || member.admin ? (
        <View style={[styles.adminBadge, dark && dl.adminBadge]}>
          <Text style={[styles.adminBadgeText, dark && dl.adminBadgeText]}>{t('مسؤول')}</Text>
        </View>
      ) : null}
    </View>
  );
};

const { width } = Dimensions.get('window');
const cellWidth = (width - 24 - 24 - 16) / 3;

const baseStyles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#F0F2F5',
  },
  header: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingBottom: 10,
  },
  closeBtn: {
    padding: 4,
  },
  headerTitle: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '800',
  },
  scrollContent: {
    paddingBottom: 30,
  },

  // ── Unified card system ──────────────────────────────────────────
  card: {
    marginTop: 10,
    marginHorizontal: 12,
    paddingHorizontal: 12,
    paddingVertical: 12,
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    elevation: 1,
    shadowColor: '#0B1B15',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.07,
    shadowRadius: 3,
  },
  cardHeader: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 10,
  },
  cardTitleWrap: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 8,
  },
  cardTitleIcon: {
    width: 22,
    height: 22,
    borderRadius: 7,
    backgroundColor: 'rgba(0, 168, 132, 0.12)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  cardTitle: {
    color: '#111B21',
    fontSize: 13,
    fontWeight: '800',
  },
  countPill: {
    minWidth: 22,
    height: 19,
    borderRadius: 10,
    paddingHorizontal: 7,
    backgroundColor: '#EEF2F5',
    alignItems: 'center',
    justifyContent: 'center',
  },
  countPillText: {
    color: '#667781',
    fontSize: 11,
    fontWeight: '700',
  },

  // ── Hero ─────────────────────────────────────────────────────────
  heroCard: {
    alignItems: 'center',
    paddingVertical: 12,
  },
  avatarTouchWrap: {
    position: 'relative',
    marginBottom: 6,
  },
  avatarWrap: {
    borderRadius: 34,
    borderWidth: 2,
    borderColor: Colors.primary,
    overflow: 'hidden',
  },
  zoomHintBadge: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    width: 18,
    height: 18,
    borderRadius: 9,
    backgroundColor: Colors.primary,
    borderWidth: 2,
    borderColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  tapToZoomHint: {
    color: '#8A9AA3',
    fontSize: 10.5,
    marginTop: 4,
  },
  nameRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 6,
    maxWidth: '92%',
    marginBottom: 4,
  },
  contactName: {
    color: '#111B21',
    fontSize: 15,
    fontWeight: '800',
  },
  nameEditRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 8,
    alignSelf: 'stretch',
    marginHorizontal: 14,
    marginBottom: 8,
  },
  nameInput: {
    flex: 1,
    backgroundColor: '#F6F8FA',
    color: '#111B21',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#E5E7EB',
    paddingHorizontal: 10,
    paddingVertical: 6,
    fontSize: 13.5,
    textAlign: 'right',
  },
  saveNameBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: Colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cancelNameBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: '#EEF2F5',
    alignItems: 'center',
    justifyContent: 'center',
  },
  phoneRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginBottom: 6,
  },
  copyPhoneBtn: {
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: 'rgba(0, 168, 132, 0.10)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  contactPhone: {
    color: '#667781',
    fontSize: 12.5,
    letterSpacing: 0.4,
  },
  sessionBadge: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 4,
    backgroundColor: 'rgba(0, 168, 132, 0.10)',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 11,
    borderWidth: 1,
    borderColor: 'rgba(0, 168, 132, 0.22)',
  },
  sessionText: {
    color: '#008069',
    fontSize: 11,
    fontWeight: '700',
  },

  // ── Segmented tabs ───────────────────────────────────────────────
  segTrack: {
    flexDirection: 'row-reverse',
    backgroundColor: '#EEF2F5',
    borderRadius: 10,
    padding: 3,
    marginBottom: 8,
  },
  segBtn: {
    flex: 1,
    paddingVertical: 6,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segBtnActive: {
    backgroundColor: '#FFFFFF',
    elevation: 1,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.1,
    shadowRadius: 2,
  },
  segText: {
    fontSize: 11,
    color: '#667781',
    fontWeight: '600',
  },
  segTextActive: {
    color: '#008069',
    fontWeight: '700',
  },

  // ── Preference rows (wallpaper) ──────────────────────────────────
  prefRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 9,
    paddingVertical: 9,
  },
  prefRowBorder: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#EEF2F5',
  },
  prefIconWrap: {
    width: 30,
    height: 30,
    borderRadius: 9,
    backgroundColor: 'rgba(0, 168, 132, 0.10)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  prefIconWrapDanger: {
    backgroundColor: 'rgba(239, 68, 68, 0.10)',
  },
  prefText: {
    flex: 1,
    textAlign: 'right',
    color: '#111B21',
    fontSize: 12.5,
    fontWeight: '600',
  },

  // ── Links ────────────────────────────────────────────────────────
  linkRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 9,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#EEF2F5',
  },
  linkIconWrap: {
    width: 28,
    height: 28,
    borderRadius: 8,
    backgroundColor: 'rgba(14, 165, 233, 0.10)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  linkUrl: {
    fontSize: 11.5,
    color: '#0EA5E9',
    textAlign: 'right',
  },
  linkBody: {
    fontSize: 11.5,
    color: '#667781',
    textAlign: 'right',
    marginTop: 2,
  },

  // ── Members ──────────────────────────────────────────────────────
  memberRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 9,
    paddingVertical: 8,
  },
  memberRowBorder: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#EEF2F5',
  },
  memberAvatar: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  memberAvatarText: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '700',
  },
  memberTextWrap: {
    flex: 1,
    alignItems: 'flex-end',
  },
  memberName: {
    color: '#111B21',
    fontSize: 13,
    fontWeight: '600',
    textAlign: 'right',
  },
  memberPhone: {
    color: '#667781',
    fontSize: 11,
    marginTop: 1,
    textAlign: 'right',
  },
  adminBadge: {
    backgroundColor: 'rgba(0, 168, 132, 0.12)',
    borderRadius: 5,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  adminBadgeText: {
    color: '#008069',
    fontSize: 9.5,
    fontWeight: '700',
  },
  pastMembersLine: {
    color: '#8A9AA3',
    fontSize: 10.5,
    textAlign: 'right',
    marginTop: 8,
  },

  // ── Media grid ───────────────────────────────────────────────────
  mediaLoadingWrap: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 16,
  },
  mediaLoadingText: {
    color: '#667781',
    fontSize: 12,
  },
  noMediaText: {
    color: '#8A9AA3',
    fontSize: 11.5,
    textAlign: 'center',
    paddingVertical: 14,
  },
  mediaGrid: {
    flexDirection: 'row-reverse',
    flexWrap: 'wrap',
    gap: 8,
  },
  mediaCell: {
    width: cellWidth,
    height: cellWidth,
    borderRadius: 8,
    overflow: 'hidden',
    backgroundColor: '#EEF2F5',
  },
  cellImage: {
    width: '100%',
    height: '100%',
  },
  cellPlaceholder: {
    width: '100%',
    height: '100%',
    alignItems: 'center',
    justifyContent: 'center',
  },
  cellAudioLabel: {
    color: '#667781',
    fontSize: 9,
    marginTop: 3,
  },
  cellDocLabel: {
    color: '#008069',
    fontSize: 9,
    fontWeight: '700',
    marginTop: 3,
  },

  // ── Fullscreen avatar viewer (stays dark) ────────────────────────
  viewerRoot: {
    flex: 1,
    backgroundColor: '#000000',
  },
  viewerHeader: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingBottom: 12,
    backgroundColor: 'rgba(11, 20, 26, 0.85)',
    zIndex: 20,
  },
  viewerRightGroup: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    flex: 1,
    gap: 10,
  },
  viewerTitleWrap: {
    flex: 1,
    alignItems: 'flex-end',
  },
  viewerTitle: {
    color: '#FFFFFF',
    fontSize: 15.5,
    fontWeight: '700',
    textAlign: 'right',
  },
  viewerSub: {
    color: '#94A3B8',
    fontSize: 11.5,
    marginTop: 1,
  },
  viewerLeftActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  viewerIconBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: 'rgba(255,255,255,0.12)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  downloadPillBtn: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 5,
    backgroundColor: Colors.primary,
    paddingHorizontal: 13,
    height: 36,
    borderRadius: 18,
  },
  downloadPillText: {
    color: '#FFFFFF',
    fontSize: 12.5,
    fontWeight: '800',
  },
  viewerStage: {
    flex: 1,
  },
});


// «الوضع الداكن»
const baseDl = StyleSheet.create({
  mediaCell: { backgroundColor: ChatDark.insetBg },
  container: { backgroundColor: ChatDark.bg },
  card: { backgroundColor: ChatDark.surface },
  cardTitle: { color: ChatDark.text },
  countPill: { backgroundColor: ChatDark.surfaceAlt },
  countPillText: { color: ChatDark.textSub },
  zoomHintBadge: { borderColor: ChatDark.surface },
  nameInput: { backgroundColor: ChatDark.insetBg, color: ChatDark.text, borderColor: ChatDark.hairline },
  cancelNameBtn: { backgroundColor: ChatDark.surfaceAlt },
  contactName: { color: ChatDark.text },
  contactPhone: { color: ChatDark.textSub },
  sessionBadge: { backgroundColor: 'rgba(0,168,132,0.12)', borderColor: 'rgba(0,168,132,0.30)' },
  sessionText: { color: '#00A884' },
  tapToZoomHint: { color: ChatDark.meta },
  segTrack: { backgroundColor: ChatDark.surfaceAlt },
  segBtnActive: { backgroundColor: ChatDark.surface },
  segText: { color: ChatDark.textSub },
  segTextActive: { color: '#00A884' },
  mediaLoadingText: { color: ChatDark.textSub },
  noMediaText: { color: ChatDark.meta },
  linkRow: { borderBottomColor: ChatDark.hairline },
  linkIconWrap: { backgroundColor: 'rgba(14,165,233,0.16)' },
  linkUrl: { color: '#53BDEB' },
  linkBody: { color: ChatDark.textSub },
  cellDocLabel: { color: '#00A884' },
  cellAudioLabel: { color: ChatDark.textSub },
  prefRowBorder: { borderBottomColor: ChatDark.hairline },
  prefText: { color: ChatDark.text },
  memberRowBorder: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: ChatDark.hairline },
  memberName: { color: ChatDark.text },
  memberPhone: { color: ChatDark.textSub },
  adminBadge: { backgroundColor: 'rgba(0,168,132,0.16)' },
  adminBadgeText: { color: '#00A884' },
  pastMembersLine: { color: ChatDark.meta },
});
