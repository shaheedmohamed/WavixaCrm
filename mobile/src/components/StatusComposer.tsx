import React, { useCallback, useRef, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Modal,
  Pressable,
  TextInput,
  TouchableOpacity,
  ActivityIndicator,
  Alert,
  FlatList,
  KeyboardAvoidingView,
  Platform,
} from 'react-native';
import { Image } from 'expo-image';
import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import * as ImagePicker from 'expo-image-picker';
import {
  useAudioRecorder,
  RecordingOptions,
  RecordingPresets,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
} from 'expo-audio';
import { useVideoPlayer, VideoView } from 'expo-video';
import { chatService } from '../services/chatService';
import { resolveUrl } from '../services/media';
import { StatusPrivacy, Conversation } from '../types/crm';
import { useDarkMode } from '../hooks/useDarkMode';
import { t, tf, useDirStyles } from '../services/i18n';

// WhatsApp's text-status palette (the swatch row in its composer).
const BG_COLORS = [
  '#075E54', '#1BAA55', '#34B7F1', '#00A0F2', '#5856D6', '#7B61FF',
  '#9E1BC7', '#C9007A', '#E53935', '#F9670D', '#FAAD00', '#6D7175',
  '#0B141A', '#4285F4', '#128C7E', '#8D6E63', '#546E7A', '#D81B60',
];

// WhatsApp's font carousel — kept visual-light: system weights/serifs.
const FONTS: { label: string; style: object }[] = [
  { label: 'Aa', style: { fontWeight: '400' } },
  { label: 'Aa', style: { fontWeight: '700' } },
  { label: 'Aa', style: { fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace', fontWeight: '700' } },
  { label: 'Aa', style: { fontStyle: 'italic', fontWeight: '500' } },
  { label: 'Aa', style: { fontFamily: Platform.OS === 'ios' ? 'Georgia' : 'serif', fontWeight: '700' } },
];
// engine font enum mirrors WhatsApp's extendedTextMessage font field.
const FONT_ENUM = [0, 6, 10, 1, 9];

const VOICE_OPTIONS: RecordingOptions = {
  ...RecordingPresets.HIGH_QUALITY,
  sampleRate: 24000,
  numberOfChannels: 1,
  bitRate: 32000,
};
const VOICE_MAX_SEC = 30;

export type ComposerMode = 'text' | 'media' | 'voice';

interface Props {
  visible: boolean;
  mode: ComposerMode;
  privacy: StatusPrivacy | null;
  onClose: () => void;
  onPosted: () => void;
}

const VideoPreview: React.FC<{ uri: string }> = ({ uri }) => {
  const player = useVideoPlayer(uri, (p) => {
    p.loop = true;
    p.muted = true;
    p.play();
  });
  return (
    <VideoView
      player={player}
      style={StyleSheet.absoluteFill}
      contentFit="contain"
      nativeControls={false}
      surfaceType="textureView"
    />
  );
};

export const StatusComposer: React.FC<Props> = ({ visible, mode, privacy, onClose, onPosted }) => {
  const styles = useDirStyles(baseStyles);
  const dark = useDarkMode();
  const [text, setText] = useState('');
  const [bgIdx, setBgIdx] = useState(0);
  const [fontIdx, setFontIdx] = useState(0);
  const [media, setMedia] = useState<{ uri: string; kind: 'image' | 'video'; mimeType?: string } | null>(null);
  const [caption, setCaption] = useState('');
  const [sending, setSending] = useState(false);
  const [uploadPct, setUploadPct] = useState(0);

  const [audience, setAudience] = useState<StatusPrivacy>(privacy ?? { mode: 'contacts', list: [] });
  const [audienceOpen, setAudienceOpen] = useState(false);
  const [contacts, setContacts] = useState<Conversation[]>([]);
  const [contactSearch, setContactSearch] = useState('');

  // Voice recording state.
  const recorder = useAudioRecorder(VOICE_OPTIONS);
  const [recSecs, setRecSecs] = useState(0);
  const recTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  const recStarted = useRef(false);

  // Reset per open.
  const [wasVisible, setWasVisible] = useState(false);
  if (visible !== wasVisible) {
    setWasVisible(visible);
    if (visible) {
      setText('');
      setCaption('');
      setMedia(null);
      setSending(false);
      setUploadPct(0);
      setAudience(privacy ?? { mode: 'contacts', list: [] });
      setAudienceOpen(false);
      setRecSecs(0);
      recStarted.current = false;
      if (mode === 'media') void pickMedia();
      if (mode === 'voice') void startVoice();
    }
  }

  // Function declarations (hoisted) — the render-phase reset above calls
  // them; they only execute on open, after `recorder` exists.
  async function pickMedia() {
    try {
      const res = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images', 'videos'],
        quality: 0.9,
        videoMaxDuration: 30,
      });
      if (res.canceled || !res.assets?.length) {
        onClose();
        return;
      }
      const a = res.assets[0];
      const isVideo = a.type === 'video' || /\.(mp4|mov|m4v|3gp)$/i.test(a.uri);
      setMedia({
        uri: a.uri,
        kind: isVideo ? 'video' : 'image',
        mimeType: a.mimeType || (isVideo ? 'video/mp4' : 'image/jpeg'),
      });
    } catch {
      onClose();
    }
  }

  async function startVoice() {
    try {
      const perm = await requestRecordingPermissionsAsync();
      if (!perm.granted) {
        Alert.alert(t('الصلاحية مطلوبة'), t('اسمح باستخدام الميكروفون لتسجيل حالة صوتية'));
        onClose();
        return;
      }
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
      await recorder.prepareToRecordAsync();
      recorder.record();
      recStarted.current = true;
      setRecSecs(0);
      recTimer.current = setInterval(() => {
        setRecSecs((s) => {
          if (s + 1 >= VOICE_MAX_SEC) {
            // 30s cap — same as WhatsApp's voice-status limit.
            void finishVoice(true);
            return VOICE_MAX_SEC;
          }
          return s + 1;
        });
      }, 1000);
    } catch (e: any) {
      Alert.alert(t('خطأ'), e?.message || t('تعذر بدء التسجيل'));
      onClose();
    }
  }

  const finishVoice = useCallback(
    async (send: boolean) => {
      if (recTimer.current) clearInterval(recTimer.current);
      recTimer.current = null;
      const didStart = recStarted.current;
      recStarted.current = false;
      try {
        if (didStart) await recorder.stop();
      } catch {}
      setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true }).catch(() => {});
      if (!send) {
        onClose();
        return;
      }
      const uri = recorder.uri;
      if (!uri) {
        Alert.alert(t('خطأ'), t('لم يتم حفظ التسجيل'));
        onClose();
        return;
      }
      void submit({ uri, kind: 'voice' });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [recorder, onClose, audience]
  );

  const submit = async (fileOverride?: { uri: string; kind: 'voice' }) => {
    if (sending) return;
    setSending(true);
    try {
      let res;
      if (fileOverride?.kind === 'voice') {
        res = await chatService.postStatus({
          type: 'voice',
          file: { uri: fileOverride.uri, name: 'status_voice.m4a', mimeType: 'audio/m4a' },
          privacy: audience,
          backgroundColor: BG_COLORS[bgIdx],
        });
      } else if (mode === 'text') {
        if (!text.trim()) {
          setSending(false);
          return;
        }
        res = await chatService.postStatus({
          type: 'text',
          text: text.trim(),
          backgroundColor: BG_COLORS[bgIdx],
          font: FONT_ENUM[fontIdx],
          privacy: audience,
        });
      } else if (media) {
        res = await chatService.postStatus({
          type: media.kind,
          caption: caption.trim(),
          file: { uri: media.uri, mimeType: media.mimeType },
          privacy: audience,
          onUploadProgress: setUploadPct,
        });
      }
      if (res?.success) {
        onPosted();
        onClose();
      } else {
        Alert.alert(t('خطأ'), res?.message || t('فشل نشر الحالة'));
      }
    } catch (e: any) {
      Alert.alert(t('خطأ'), e?.response?.data?.message || e?.message || t('فشل نشر الحالة'));
    } finally {
      setSending(false);
    }
  };

  const audienceLabel =
    audience.mode === 'contacts'
      ? t('جهات اتصالي')
      : audience.mode === 'except'
        ? tf('جهات اتصالي ما عدا {}', audience.list.length)
        : tf('المشاركة مع {} فقط', audience.list.length);

  const openAudiencePicker = () => {
    Alert.alert(t('خصوصية الحالة'), t('من يمكنه رؤية تحديثات حالتي؟'), [
      {
        text: t('جهات اتصالي'),
        onPress: () => setAudience({ mode: 'contacts', list: [] }),
      },
      {
        text: t('جهات اتصالي ما عدا…'),
        onPress: () => {
          setAudience((a) => ({ ...a, mode: 'except' }));
          void loadContacts();
          setAudienceOpen(true);
        },
      },
      {
        text: t('المشاركة مع… فقط'),
        onPress: () => {
          setAudience((a) => ({ ...a, mode: 'only' }));
          void loadContacts();
          setAudienceOpen(true);
        },
      },
      { text: t('إلغاء'), style: 'cancel' },
    ]);
  };

  const loadContacts = async () => {
    try {
      const res = await chatService.getConversations({ per_page: 200 });
      setContacts(
        (res?.conversations || []).filter(
          (c) => c.contact_jid && !c.contact_jid.endsWith('@g.us') && !c.contact_jid.endsWith('@newsletter')
        )
      );
    } catch {}
  };

  const toggleAudienceContact = (phone: string) => {
    setAudience((a) => ({
      ...a,
      list: a.list.includes(phone) ? a.list.filter((p) => p !== phone) : [...a.list, phone],
    }));
  };

  const filteredContacts = contacts.filter((c) => {
    const q = contactSearch.trim();
    if (!q) return true;
    return (c.contact_name || '').includes(q) || (c.contact_phone || '').includes(q);
  });

  const isVoice = mode === 'voice';
  const isText = mode === 'text';

  return (
    <Modal visible={visible} animationType="slide" transparent={false} onRequestClose={onClose}>
      <View
        style={[
          styles.root,
          isText && { backgroundColor: BG_COLORS[bgIdx] },
          isVoice && { backgroundColor: BG_COLORS[bgIdx] },
          !isText && !isVoice && styles.rootMedia,
          dark && !isText && !isVoice && { backgroundColor: '#000' },
        ]}
      >
        {/* Header */}
        <View style={styles.header}>
          <Pressable onPress={() => (isVoice ? finishVoice(false) : onClose())} hitSlop={12}>
            <Ionicons name="close" size={26} color="#FFFFFF" />
          </Pressable>
          <Text style={styles.headerTitle}>
            {isText ? t('حالة نصية') : isVoice ? t('حالة صوتية') : t('إرسال إلى حالتي')}
          </Text>
          <View style={{ width: 26 }} />
        </View>

        {/* Body */}
        <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          {isText && (
            <View style={styles.textWrap}>
              <TextInput
                style={[styles.textInput, FONTS[fontIdx].style]}
                multiline
                placeholder={t('اكتب حالة')}
                placeholderTextColor="rgba(255,255,255,0.55)"
                value={text}
                onChangeText={setText}
                maxLength={700}
                textAlign="center"
                autoFocus
              />
            </View>
          )}

          {isVoice && (
            <View style={styles.voiceWrap}>
              <MaterialCommunityIcons name="microphone" size={72} color="rgba(255,255,255,0.9)" />
              <Text style={styles.voiceTimer}>
                {recSecs} / {VOICE_MAX_SEC} {t('ث')}
              </Text>
              <Text style={styles.voiceHint}>{t('جاري التسجيل… اضغط إرسال للنشر')}</Text>
            </View>
          )}

          {mode === 'media' && media && (
            <View style={styles.mediaWrap}>
              {media.kind === 'video' ? (
                <VideoPreview uri={media.uri} />
              ) : (
                <Image source={{ uri: media.uri }} style={StyleSheet.absoluteFill} contentFit="contain" />
              )}
            </View>
          )}
        </KeyboardAvoidingView>

        {/* Bottom bar: caption (media) + font/bg (text) + audience + send */}
        <View style={styles.bottom}>
          {mode === 'media' && (
            <TextInput
              style={styles.captionInput}
              placeholder={t('أضف تسمية توضيحية…')}
              placeholderTextColor="rgba(255,255,255,0.6)"
              value={caption}
              onChangeText={setCaption}
              maxLength={2000}
            />
          )}

          {isText && (
            <View style={styles.toolRow}>
              <Pressable style={styles.toolBtn} onPress={() => setFontIdx((f) => (f + 1) % FONTS.length)}>
                <Text style={styles.toolText}>T</Text>
              </Pressable>
              <Pressable style={styles.toolBtn} onPress={() => setBgIdx((i) => (i + 1) % BG_COLORS.length)}>
                <Ionicons name="color-palette" size={22} color="#FFFFFF" />
              </Pressable>
            </View>
          )}

          {isVoice && (
            <View style={styles.toolRow}>
              <Pressable style={styles.toolBtn} onPress={() => setBgIdx((i) => (i + 1) % BG_COLORS.length)}>
                <Ionicons name="color-palette" size={22} color="#FFFFFF" />
              </Pressable>
            </View>
          )}

          <View style={styles.sendRow}>
            <TouchableOpacity style={styles.audienceChip} onPress={openAudiencePicker}>
              <Ionicons name="lock-closed" size={12} color="#FFFFFF" />
              <Text style={styles.audienceText}>{audienceLabel}</Text>
              <Ionicons name="chevron-up" size={12} color="#FFFFFF" />
            </TouchableOpacity>

            {mode === 'media' && !media ? (
              <TouchableOpacity style={styles.pickBtn} onPress={pickMedia}>
                <Ionicons name="images" size={20} color="#FFFFFF" />
                <Text style={styles.pickText}>{t('اختيار')}</Text>
              </TouchableOpacity>
            ) : (
              <TouchableOpacity
                style={[styles.sendBtn, sending && { opacity: 0.6 }]}
                onPress={() => (isVoice ? finishVoice(true) : submit())}
                disabled={sending}
              >
                {sending ? (
                  <ActivityIndicator color="#075E54" size="small" />
                ) : (
                  <Ionicons name="send" size={20} color="#075E54" />
                )}
              </TouchableOpacity>
            )}
          </View>
          {sending && uploadPct > 0 && (
            <Text style={styles.uploadPct}>{t('جاري الرفع')} {uploadPct}%</Text>
          )}
        </View>

        {/* Audience multi-select sheet (except/only) */}
        {audienceOpen && (audience.mode === 'except' || audience.mode === 'only') && (
          <View style={styles.audSheet}>
            <View style={styles.audHeader}>
              <Text style={styles.audTitle}>
                {audience.mode === 'except' ? t('استبعاد جهات الاتصال') : t('المشاركة مع')}
              </Text>
              <Pressable onPress={() => setAudienceOpen(false)} hitSlop={12}>
                <Ionicons name="checkmark" size={24} color="#FFFFFF" />
              </Pressable>
            </View>
            <TextInput
              style={styles.audSearch}
              placeholder={t('بحث…')}
              placeholderTextColor="rgba(255,255,255,0.5)"
              value={contactSearch}
              onChangeText={setContactSearch}
            />
            <FlatList
              data={filteredContacts}
              keyExtractor={(c) => String(c.id)}
              style={{ flex: 1 }}
              renderItem={({ item: c }) => {
                const phone = c.contact_phone || c.contact_jid.replace(/\D/g, '');
                const sel = audience.list.includes(phone);
                return (
                  <TouchableOpacity style={styles.audRow} onPress={() => toggleAudienceContact(phone)}>
                    <View style={styles.audAvatar}>
                      {c.contact_avatar ? (
                        <Image source={{ uri: resolveUrl(c.contact_avatar) ?? undefined }} style={styles.audAvatarImg} />
                      ) : (
                        <Ionicons name="person" size={18} color="rgba(255,255,255,0.6)" />
                      )}
                    </View>
                    <Text style={styles.audName} numberOfLines={1}>
                      {c.contact_name || `+${phone}`}
                    </Text>
                    <Ionicons
                      name={sel ? 'checkmark-circle' : 'ellipse-outline'}
                      size={22}
                      color={sel ? '#25D366' : 'rgba(255,255,255,0.4)'}
                    />
                  </TouchableOpacity>
                );
              }}
            />
          </View>
        )}
      </View>
    </Modal>
  );
};

const baseStyles = StyleSheet.create({
  root: { flex: 1 },
  rootMedia: { backgroundColor: '#000000' },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingTop: Platform.OS === 'ios' ? 54 : 18,
    paddingBottom: 10,
  },
  headerTitle: { color: '#FFFFFF', fontSize: 16, fontWeight: '700' },
  textWrap: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 24 },
  textInput: {
    color: '#FFFFFF',
    fontSize: 26,
    lineHeight: 38,
    textAlign: 'center',
    width: '100%',
    maxHeight: '80%',
  },
  mediaWrap: { flex: 1 },
  voiceWrap: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 14 },
  voiceTimer: { color: '#FFFFFF', fontSize: 22, fontWeight: '700' },
  voiceHint: { color: 'rgba(255,255,255,0.7)', fontSize: 13.5 },
  bottom: { paddingHorizontal: 14, paddingBottom: Platform.OS === 'ios' ? 34 : 16, gap: 10 },
  captionInput: {
    backgroundColor: 'rgba(0,0,0,0.4)',
    borderRadius: 22,
    paddingHorizontal: 16,
    paddingVertical: 10,
    color: '#FFFFFF',
    fontSize: 15,
    textAlign: 'right',
  },
  toolRow: { flexDirection: 'row', gap: 10, justifyContent: 'flex-end' },
  toolBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: 'rgba(0,0,0,0.25)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  toolText: { color: '#FFFFFF', fontSize: 18, fontWeight: '700' },
  sendRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  audienceChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: 'rgba(0,0,0,0.35)',
    borderRadius: 16,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  audienceText: { color: '#FFFFFF', fontSize: 12.5, fontWeight: '600' },
  sendBtn: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: '#25D366',
    alignItems: 'center',
    justifyContent: 'center',
  },
  pickBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#25D366',
    borderRadius: 24,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  pickText: { color: '#FFFFFF', fontWeight: '700' },
  uploadPct: { color: 'rgba(255,255,255,0.8)', fontSize: 12, textAlign: 'center' },
  audSheet: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: 'rgba(11,20,26,0.97)',
    paddingTop: Platform.OS === 'ios' ? 54 : 18,
    paddingHorizontal: 14,
  },
  audHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 },
  audTitle: { color: '#FFFFFF', fontSize: 17, fontWeight: '700' },
  audSearch: {
    backgroundColor: 'rgba(255,255,255,0.12)',
    borderRadius: 20,
    paddingHorizontal: 14,
    paddingVertical: 8,
    color: '#FFFFFF',
    textAlign: 'right',
    marginBottom: 8,
  },
  audRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 9 },
  audAvatar: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: 'rgba(255,255,255,0.12)',
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  audAvatarImg: { width: 38, height: 38 },
  audName: { flex: 1, color: '#FFFFFF', fontSize: 15, textAlign: 'right' },
});
