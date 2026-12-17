import React, {
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  Alert,

  Platform,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  Vibration,
  View,
} from 'react-native';
import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { runOnJS, useSharedValue } from 'react-native-reanimated';
import {
  useAudioRecorder,
  RecordingPresets,
  RecordingOptions,
  getRecordingPermissionsAsync,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
} from 'expo-audio';
import * as Clipboard from 'expo-clipboard';
import { Colors, ChatDark } from '../constants/theme';
import { drafts } from '../services/drafts';
import { chatService } from '../services/chatService';
import { invalidatePlaybackAudioMode } from './AudioMessageBubble';
import { GroupMember, MentionRef } from '../types/crm';
import { isRTL, t, useDirStyles } from '../services/i18n';

export interface ChatInputBarHandle {
  focus: () => void;
  appendText: (snippet: string) => void;
  setText: (value: string) => void;
  getText: () => string;
  insertEmoji: (emoji: string) => void;
}

interface ChatInputBarProps {
  bottomInset: number;
  isKeyboardVisible: boolean;
  emojiOpen: boolean;
  onToggleEmoji: () => void;
  onFocusInput?: () => void;
  onSendText: (text: string, mentions?: string[], mentionRefs?: MentionRef[]) => void;
  onSendVoice: (uri: string, durationSec: number) => void;
  onOpenAttach: () => void;
  onOpenCameraQuick: () => void;
  onOpenQuickReplies: () => void;
  /** Long-press the send button → scheduled-message picker. */
  onSchedule?: () => void;
  /** Clipboard carries an image — user tapped the paste chip. */
  onPasteImage?: () => void;
  // Enables per-chat drafts + the outbound "typing…" chatstate relay.
  conversationId?: number;
  /** Group members — enables the @mention suggestion list while typing. */
  mentionMembers?: GroupMember[];
  /** WhatsApp-dark palette on the waDark wallpaper. */
  dark?: boolean;
}

type RecMode = 'off' | 'hold' | 'lock';

const LOCK_DIST = 64;
const CANCEL_DIST = 64;

// Voice notes only need mono speech bandwidth — ~4x smaller than stereo
// HIGH_QUALITY (128kbps 44.1kHz), cutting mobile upload + server transcode
// latency dramatically while keeping voice crystal clear.
const VOICE_RECORDING_OPTIONS: RecordingOptions = {
  ...RecordingPresets.HIGH_QUALITY,
  sampleRate: 24000,
  numberOfChannels: 1,
  bitRate: 32000,
};

const recVibrate = () => {
  try {
    Vibration.vibrate(10);
  } catch {}
};

// ── Programmatic text writes on Android Fabric ─────────────────────────
// `inputRef.clear()` is dispatched with the `mostRecentEventCount` captured
// at the last render — a paste/IME batch bumps the native counter before JS
// re-renders, so `canUpdateWithEventCount` silently drops the clear and the
// pasted text resurrects, then re-sends glued to the next message.
// `setNativeProps({text})` is worse on Fabric: it lands in the shadow node's
// `nativeProps_DEPRECATED`, which UIManager re-merges over every subsequent
// commit, sticking `text` as a persistent prop that state pushes keep
// re-applying. `setTextAndSelection` writes the buffer + cursor atomically
// in native code instead, and `nativeEventCount` only ever increments via
// the text watcher, so Int32.MAX_VALUE can never be rejected as stale.
const ANDROID_TEXT_INPUT_COMMANDS: {
  setTextAndSelection?: (
    ref: unknown,
    eventCount: number,
    text: string | null,
    start: number,
    end: number
  ) => void;
} | null =
  Platform.OS === 'android'
    ? // eslint-disable-next-line @typescript-eslint/no-require-imports
      require('react-native/Libraries/Components/TextInput/AndroidTextInputNativeComponent')
        .Commands
    : null;
const FORCED_EVENT_COUNT = 0x7fffffff;

function setNativeTextAndSelection(
  instance: React.ComponentRef<typeof TextInput> | null,
  next: string,
  caret?: number
): void {
  if (!instance) return;
  const pos = Math.max(0, Math.min(caret ?? next.length, next.length));
  const host =
    (instance as { getNativeRef?: () => unknown }).getNativeRef?.() ?? instance;
  if (ANDROID_TEXT_INPUT_COMMANDS?.setTextAndSelection) {
    ANDROID_TEXT_INPUT_COMMANDS.setTextAndSelection(host, FORCED_EVENT_COUNT, next, pos, pos);
    return;
  }
  const legacy = instance as { clear?: () => void; setNativeProps?: (p: object) => void };
  if (next === '') {
    legacy.clear?.();
  } else {
    legacy.setNativeProps?.({ text: next });
  }
}

const ChatInputBarInner = forwardRef<ChatInputBarHandle, ChatInputBarProps>(
  function ChatInputBar(
    {
      bottomInset,
      isKeyboardVisible,
      emojiOpen,
      onToggleEmoji,
      onFocusInput,
      onSendText,
      onSendVoice,
      onOpenAttach,
      onOpenCameraQuick,
      onOpenQuickReplies,
      onSchedule,
      onPasteImage,
      conversationId,
      mentionMembers,
      dark = false,
    },
    ref
  ) {
    // Uncontrolled TextInput: textRef holds the live text without re-writing
    // Android EditText's Editable buffer on every keystroke (prevents Arabic
    // IME composition resets and cursor/keyboard drops on Fabric).
    const d = useDirStyles(baseD);
    const styles = useDirStyles(baseStyles);
    const textRef = useRef('');
    const [hasText, setHasText] = useState(false);
    const [mentionQuery, setMentionQuery] = useState<string | null>(null);
    const selRef = useRef<{ start: number; end: number }>({ start: 0, end: 0 });
    const [recMode, setRecModeState] = useState<RecMode>('off');
    const [recordSecs, setRecordSecs] = useState(0);
    const [willCancel, setWillCancel] = useState(false);
    const [recPaused, setRecPaused] = useState(false);

    const recModeRef = useRef<RecMode>('off');
    const didStartRef = useRef(false);
    const recStartedAtRef = useRef(0);
    const recAccumMsRef = useRef(0);
    const micPermGrantedRef = useRef(false);

    const lockedSV = useSharedValue(false);
    const willCancelSV = useSharedValue(false);
    const panEnabledSV = useSharedValue(true);

    const inputRef = useRef<React.ComponentRef<typeof TextInput>>(null);

    // ── @mentions (groups) ────────────────────────────────────────────
    type PendingMention = { token: string; jid: string; name: string; phone?: string | null };
    const mentionsRef = useRef<PendingMention[]>([]);
    const mentionMembersRef = useRef(mentionMembers);
    useEffect(() => {
      mentionMembersRef.current = mentionMembers;
    }, [mentionMembers]);

    // ── Draft restore + outbound typing relay ────────────────────────
    const draftLoadedForRef = useRef<number | null>(null);
    const draftTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const lastTypingSentRef = useRef(0);
    const typingHadTextRef = useRef(false);
    const conversationIdRef = useRef(conversationId);
    useEffect(() => {
      conversationIdRef.current = conversationId;
    }, [conversationId]);

    const applyProgrammaticText = useCallback((next: string, focusAfter = false, caretPos?: number) => {
      textRef.current = next;
      const nonEmpty = next.trim().length > 0;
      setHasText((prev) => (prev === nonEmpty ? prev : nonEmpty));
      setNativeTextAndSelection(inputRef.current, next, caretPos);
      if (mentionMembersRef.current?.length) {
        const m = next.match(/(?:^|\s)@([^\s@]*)$/);
        setMentionQuery(m ? m[1] : null);
      } else {
        setMentionQuery((prev) => (prev === null ? prev : null));
      }
      if (mentionsRef.current.length) {
        mentionsRef.current = mentionsRef.current.filter((r) => next.includes(r.token));
      }
      if (conversationIdRef.current != null) {
        if (draftTimerRef.current) clearTimeout(draftTimerRef.current);
        if (next.length > 0) {
          const cid = conversationIdRef.current;
          draftTimerRef.current = setTimeout(() => drafts.set(cid, next), 300);
        } else {
          drafts.clear(conversationIdRef.current);
        }
      }
      if (focusAfter) {
        requestAnimationFrame(() => inputRef.current?.focus());
      }
    }, []);

    const handleChangeText = useCallback((next: string) => {
      textRef.current = next;
      const nonEmpty = next.trim().length > 0;
      setHasText((prev) => (prev === nonEmpty ? prev : nonEmpty));

      if (mentionsRef.current.length) {
        mentionsRef.current = mentionsRef.current.filter((r) => next.includes(r.token));
      }
      if (mentionMembersRef.current?.length) {
        const m = next.match(/(?:^|\s)@([^\s@]*)$/);
        const q = m ? m[1] : null;
        setMentionQuery((prev) => (prev === q ? prev : q));
      }

      const cid = conversationIdRef.current;
      if (cid != null) {
        if (draftTimerRef.current) clearTimeout(draftTimerRef.current);
        draftTimerRef.current = setTimeout(() => {
          drafts.set(cid, textRef.current);
        }, 300);
        const now = Date.now();
        if (next.length > 0) {
          typingHadTextRef.current = true;
          if (now - lastTypingSentRef.current > 3000) {
            lastTypingSentRef.current = now;
            chatService.sendTyping(cid, 'composing');
          }
        } else if (typingHadTextRef.current) {
          typingHadTextRef.current = false;
          chatService.sendTyping(cid, 'paused');
        }
      }
    }, []);

    useEffect(() => {
      if (conversationId == null || draftLoadedForRef.current === conversationId) return;
      draftLoadedForRef.current = conversationId;
      const saved = drafts.get(conversationId);
      if (saved && !textRef.current) {
        applyProgrammaticText(saved, false);
      }
    }, [conversationId, applyProgrammaticText]);

    useEffect(
      () => () => {
        if (draftTimerRef.current) clearTimeout(draftTimerRef.current);
        if (conversationId != null && typingHadTextRef.current) {
          chatService.sendTyping(conversationId, 'paused');
        }
      },
      [conversationId]
    );

    // Pre-check mic permission once on mount so starting a voice note skips
    // an extra async permission dialog check when already granted.
    useEffect(() => {
      getRecordingPermissionsAsync()
        .then((p) => {
          if (p.granted) micPermGrantedRef.current = true;
        })
        .catch(() => {});
    }, []);

    // ── Clipboard image hint (NEVER calls getImageAsync automatically!) ──
    // Calling Clipboard.getImageAsync pops Android 13+'s "pasted from
    // clipboard" system toast which steals window focus and drops the
    // keyboard. On several OEM ROMs even primaryClipDescription reads
    // (hasImageAsync) flash that overlay — so clip reads are DEFERRED
    // while the input is focused; a toast then would drop the open
    // keyboard and Android would pop it right back (the "keyboard
    // opens/closes by itself" loop). Pending checks flush on blur.
    const [hasClipImg, setHasClipImg] = useState(false);
    const clipDismissedRef = useRef(false);
    const inputFocusedRef = useRef(false);
    const clipPendingRef = useRef(false);
    const onPasteImageRef = useRef(onPasteImage);
    useEffect(() => {
      onPasteImageRef.current = onPasteImage;
    }, [onPasteImage]);

    const checkClipboardImage = useCallback(async () => {
      if (!onPasteImageRef.current || inputFocusedRef.current) return;
      try {
        const has = await Clipboard.hasImageAsync();
        if (!has) {
          setHasClipImg(false);
          return;
        }
        if (clipDismissedRef.current) return;
        setHasClipImg(true);
      } catch {}
    }, []);

    useEffect(() => {
      void checkClipboardImage();
      const sub = Clipboard.addClipboardListener(() => {
        clipDismissedRef.current = false;
        if (inputFocusedRef.current) {
          clipPendingRef.current = true;
          return;
        }
        void checkClipboardImage();
      });
      return () => sub.remove();
    }, [checkClipboardImage]);

    const handleInputFocus = useCallback(() => {
      inputFocusedRef.current = true;
      onFocusInput?.();
    }, [onFocusInput]);

    const handleInputBlur = useCallback(() => {
      inputFocusedRef.current = false;
      if (clipPendingRef.current) {
        clipPendingRef.current = false;
        void checkClipboardImage();
      }
    }, [checkClipboardImage]);

    const mentionSuggestions = useMemo(() => {
      if (mentionQuery === null) return [];
      const q = mentionQuery.trim().toLowerCase();
      return (mentionMembers || [])
        .filter((m) => {
          if (!q) return true;
          return (
            (m.name || '').toLowerCase().includes(q) ||
            (m.phone || '').includes(q)
          );
        })
        .slice(0, 6);
    }, [mentionMembers, mentionQuery]);

    const pickMention = (member: GroupMember) => {
      const name =
        (member.name || '').trim() || (member.phone ? `+${member.phone}` : t('عضو'));
      const token = `@${name}`;
      const jid =
        member.jid || (member.phone ? `${member.phone}@s.whatsapp.net` : null);
      if (!jid) return;
      const next = textRef.current.replace(/@[^\s@]*$/, `${token} `);
      if (!mentionsRef.current.some((r) => r.token === token && r.jid === jid)) {
        mentionsRef.current = [
          ...mentionsRef.current,
          { token, jid, name, phone: member.phone ?? null },
        ];
      }
      applyProgrammaticText(next, true);
    };

    const recorder = useAudioRecorder(VOICE_RECORDING_OPTIONS);

    const setRecMode = useCallback((m: RecMode) => {
      recModeRef.current = m;
      setRecModeState(m);
    }, []);

    const insertEmoji = useCallback(
      (emoji: string) => {
        const prev = textRef.current;
        const { start, end } = selRef.current;
        const s = Math.max(0, Math.min(start, prev.length));
        const en = Math.max(s, Math.min(end, prev.length));
        const cursor = s + emoji.length;
        selRef.current = { start: cursor, end: cursor };
        const next = prev.slice(0, s) + emoji + prev.slice(en);
        // One atomic native write: text + cursor land together, no second
        // selection command racing the user's next keystroke.
        applyProgrammaticText(next, false, cursor);
        if (Platform.OS !== 'android') {
          requestAnimationFrame(() => {
            inputRef.current?.setNativeProps?.({
              selection: { start: cursor, end: cursor },
            });
          });
        }
      },
      [applyProgrammaticText]
    );

    useImperativeHandle(
      ref,
      () => ({
        focus: () => {
          inputRef.current?.focus();
        },
        appendText: (snippet: string) => {
          const prev = textRef.current;
          applyProgrammaticText(prev ? `${prev} ${snippet}` : snippet, true);
        },
        setText: (value: string) => {
          applyProgrammaticText(value, true);
        },
        getText: () => textRef.current,
        insertEmoji,
      }),
      [applyProgrammaticText, insertEmoji]
    );

    useEffect(() => {
      let t: ReturnType<typeof setInterval> | null = null;
      if (recMode !== 'off' && !recPaused) {
        t = setInterval(() => {
          const extra = recStartedAtRef.current > 0 ? Date.now() - recStartedAtRef.current : 0;
          setRecordSecs(Math.floor((recAccumMsRef.current + extra) / 1000));
        }, 250);
      }
      return () => {
        if (t) clearInterval(t);
      };
    }, [recMode, recPaused]);

    const formatRecTime = (sec: number) => {
      const m = Math.floor(sec / 60);
      const s = sec % 60;
      return `${m}:${s < 10 ? '0' : ''}${s}`;
    };

    const handleSelectionChange = useCallback(
      (e: { nativeEvent: { selection: { start: number; end: number } } }) => {
        selRef.current = e.nativeEvent.selection;
      },
      []
    );

    const handlePressSend = () => {
      const trimmed = textRef.current.trim();
      if (!trimmed) return;
      let out = trimmed;
      const jids: string[] = [];
      const refs: MentionRef[] = [];
      for (const rec of mentionsRef.current) {
        const i = out.indexOf(rec.token);
        if (i === -1) continue;
        const digits = rec.jid.split('@')[0].replace(/\D/g, '');
        if (!digits) continue;
        out = `${out.slice(0, i)}@${digits}${out.slice(i + rec.token.length)}`;
        jids.push(rec.jid);
        refs.push({ jid: rec.jid, phone: rec.phone ?? digits, name: rec.name });
      }
      mentionsRef.current = [];
      selRef.current = { start: 0, end: 0 };
      applyProgrammaticText('', false);
      if (conversationId != null) {
        drafts.clear(conversationId);
        typingHadTextRef.current = false;
        chatService.sendTyping(conversationId, 'paused');
      }
      onSendText(out, jids.length ? jids : undefined, refs.length ? refs : undefined);
    };

    const togglePauseRecording = () => {
      try {
        if (recPaused) {
          recStartedAtRef.current = Date.now();
          recorder.record();
        } else {
          if (recStartedAtRef.current > 0) {
            recAccumMsRef.current += Date.now() - recStartedAtRef.current;
            recStartedAtRef.current = 0;
          }
          recorder.pause();
        }
        recVibrate();
        setRecPaused(!recPaused);
      } catch {}
    };

    const restorePlaybackAudioMode = () => {
      invalidatePlaybackAudioMode();
      setAudioModeAsync({
        allowsRecording: false,
        playsInSilentMode: true,
        interruptionMode: 'mixWithOthers',
      }).catch(() => {});
    };

    const startRecording = useCallback(
      async (mode: RecMode) => {
        setRecMode(mode);
        setRecordSecs(0);
        setRecPaused(false);
        recAccumMsRef.current = 0;
        recStartedAtRef.current = 0;
        didStartRef.current = false;
        try {
          if (!micPermGrantedRef.current) {
            const perm = await requestRecordingPermissionsAsync();
            if (!perm.granted) {
              setRecMode('off');
              Alert.alert(
                t('الصلاحية مطلوبة'),
                t('اسمح للتطبيق باستخدام الميكروفون لتسجيل الرسائل الصوتية')
              );
              return;
            }
            micPermGrantedRef.current = true;
          }
          await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
          await recorder.prepareToRecordAsync();
          if (recModeRef.current === 'off') {
            restorePlaybackAudioMode();
            return;
          }
          recStartedAtRef.current = Date.now();
          recorder.record();
          didStartRef.current = true;
        } catch (err: any) {
          setRecMode('off');
          restorePlaybackAudioMode();
          Alert.alert(t('خطأ'), err.message || t('تعذر بدء التسجيل'));
        }
      },
      [recorder, setRecMode]
    );

    const cancelRecording = useCallback(async () => {
      const wasStarted = didStartRef.current;
      didStartRef.current = false;
      recStartedAtRef.current = 0;
      recAccumMsRef.current = 0;
      setRecMode('off');
      setWillCancel(false);
      setRecPaused(false);
      setRecordSecs(0);
      try {
        if (wasStarted) await recorder.stop();
      } catch {}
      restorePlaybackAudioMode();
    }, [recorder, setRecMode]);

    const finishAndSendRecording = useCallback(async () => {
      const extraMs =
        !recPaused && recStartedAtRef.current > 0 ? Date.now() - recStartedAtRef.current : 0;
      const totalMs = recAccumMsRef.current + extraMs;
      const capturedSecs = Math.max(1, Math.round(totalMs / 1000));
      const didStart = didStartRef.current;
      didStartRef.current = false;
      recStartedAtRef.current = 0;
      recAccumMsRef.current = 0;
      setRecMode('off');
      setWillCancel(false);
      setRecPaused(false);
      setRecordSecs(0);
      if (!didStart) {
        restorePlaybackAudioMode();
        return;
      }
      try {
        await recorder.stop();
      } catch {}
      restorePlaybackAudioMode();

      const uri = recorder.uri;
      if (!uri) {
        Alert.alert(t('خطأ'), t('لم يتم حفظ التسجيل الصوتي'));
        return;
      }
      if (totalMs < 450) return;
      onSendVoice(uri, capturedSecs);
    }, [onSendVoice, recPaused, recorder, setRecMode]);

    const startRecordingRef = useRef(startRecording);
    const cancelRecordingRef = useRef(cancelRecording);
    const finishAndSendRecordingRef = useRef(finishAndSendRecording);
    useEffect(() => {
      startRecordingRef.current = startRecording;
      cancelRecordingRef.current = cancelRecording;
      finishAndSendRecordingRef.current = finishAndSendRecording;
    }, [startRecording, cancelRecording, finishAndSendRecording]);

    const beginHoldRecord = useCallback(() => {
      recVibrate();
      setWillCancel(false);
      void startRecordingRef.current('hold');
    }, []);

    const lockHoldRecord = useCallback(() => {
      if (recModeRef.current === 'hold') {
        recVibrate();
        setRecMode('lock');
      }
    }, [setRecMode]);

    const setWillCancelJS = useCallback((v: boolean) => {
      if (v) recVibrate();
      setWillCancel(v);
    }, []);

    const endHoldRecord = useCallback((locked: boolean, cancel: boolean) => {
      if (locked || recModeRef.current !== 'hold') return;
      if (cancel) void cancelRecordingRef.current();
      else void finishAndSendRecordingRef.current();
    }, []);

    const cancelSign = isRTL() ? -1 : 1;

    useEffect(() => {
      panEnabledSV.value = recMode !== 'lock' && !hasText;
    }, [recMode, hasText, panEnabledSV]);

    const micPan = useMemo(
      () =>
        Gesture.Pan()
          .activateAfterLongPress(180)
          .onStart(() => {
            'worklet';
            if (!panEnabledSV.value) return;
            lockedSV.value = false;
            willCancelSV.value = false;
            runOnJS(beginHoldRecord)();
          })
          .onUpdate((e) => {
            'worklet';
            if (!panEnabledSV.value || lockedSV.value) return;
            if (e.translationY < -LOCK_DIST) {
              lockedSV.value = true;
              runOnJS(lockHoldRecord)();
              return;
            }
            const c = e.translationX * cancelSign > CANCEL_DIST;
            if (c !== willCancelSV.value) {
              willCancelSV.value = c;
              runOnJS(setWillCancelJS)(c);
            }
          })
          .onEnd(() => {
            'worklet';
            if (!panEnabledSV.value) return;
            runOnJS(endHoldRecord)(lockedSV.value, willCancelSV.value);
          })
          .onFinalize(() => {
            'worklet';
            lockedSV.value = false;
            willCancelSV.value = false;
          }),
      [
        panEnabledSV,
        lockedSV,
        willCancelSV,
        cancelSign,
        beginHoldRecord,
        lockHoldRecord,
        setWillCancelJS,
        endHoldRecord,
      ]
    );

    const padBottom =
      bottomInset === 0
        ? 6
        : isKeyboardVisible || emojiOpen
          ? 6
          : Math.max(bottomInset, 8);

    return (
      <View>
        {hasClipImg && onPasteImage && (
          <View style={[styles.pasteBar, dark && d.pasteBar]}>
            <View style={[styles.pasteIconBox, dark && d.pasteIconBox]}>
              <Ionicons name="image-outline" size={22} color={Colors.primary} />
            </View>
            <View style={styles.pasteBody}>
              <Text style={[styles.pasteTitle, dark && d.pasteTitle]}>{t('صورة في الحافظة')}</Text>
              <Text style={[styles.pasteSub, dark && d.pasteSub]}>{t('اضغط لصق لإرسالها')}</Text>
            </View>
            <TouchableOpacity
              style={styles.pasteBtn}
              activeOpacity={0.8}
              onPress={() => {
                onPasteImage();
                setHasClipImg(false);
              }}
            >
              <Ionicons name="clipboard-outline" size={15} color="#FFFFFF" />
              <Text style={styles.pasteBtnText}>{t('لصق')}</Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() => {
                clipDismissedRef.current = true;
                setHasClipImg(false);
              }}
              hitSlop={8}
            >
              <Ionicons name="close" size={17} color="#667781" />
            </TouchableOpacity>
          </View>
        )}
        {mentionSuggestions.length > 0 && (
          <View style={[styles.mentionPanel, dark && d.mentionPanel]}>
            {mentionSuggestions.map((m) => {
              const label =
                (m.name || '').trim() || (m.phone ? `+${m.phone}` : t('عضو'));
              const sub = m.phone ? `+${m.phone}` : m.jid;
              return (
                <TouchableOpacity
                  key={m.jid}
                  style={styles.mentionRow}
                  activeOpacity={0.7}
                  onPress={() => pickMention(m)}
                >
                  <View style={styles.mentionAvatar}>
                    <Text style={styles.mentionAvatarText}>
                      {label.slice(0, 1).toUpperCase()}
                    </Text>
                  </View>
                  <View style={styles.mentionBody}>
                    <Text style={[styles.mentionName, dark && d.mentionName]} numberOfLines={1}>
                      {label}
                    </Text>
                    <Text style={[styles.mentionPhone, dark && d.mentionPhone]} numberOfLines={1}>
                      {sub}
                    </Text>
                  </View>
                  {m.admin ? (
                    <Text style={styles.mentionAdmin}>{t('مشرف')}</Text>
                  ) : null}
                </TouchableOpacity>
              );
            })}
          </View>
        )}
        <View style={[styles.barWrap, { paddingBottom: padBottom }]}>
          <GestureDetector gesture={micPan}>
            <View collapsable={false}>
              {recMode === 'lock' ? (
                <TouchableOpacity
                  style={styles.sendFab}
                  onPress={finishAndSendRecording}
                  activeOpacity={0.82}
                >
                  <Ionicons
                    name="send"
                    size={18}
                    color="#FFFFFF"
                    style={isRTL() ? { transform: [{ scaleX: -1 }] } : undefined}
                  />
                </TouchableOpacity>
              ) : recMode === 'hold' ? (
                <View style={styles.sendFab}>
                  <Ionicons name="mic" size={21} color="#FFFFFF" />
                </View>
              ) : (
                <TouchableOpacity
                  style={styles.sendFab}
                  onPress={hasText ? handlePressSend : () => startRecording('lock')}
                  onLongPress={hasText ? onSchedule : undefined}
                  delayLongPress={450}
                  activeOpacity={0.82}
                >
                  {hasText ? (
                    <Ionicons
                      name="send"
                      size={18}
                      color="#FFFFFF"
                      style={isRTL() ? { transform: [{ scaleX: -1 }] } : undefined}
                    />
                  ) : (
                    <Ionicons name="mic" size={21} color="#FFFFFF" />
                  )}
                </TouchableOpacity>
              )}
            </View>
          </GestureDetector>

          {recMode !== 'off' ? (
            <View style={[styles.recordingPill, dark && d.recordingPill]}>
              {recMode === 'lock' ? (
                <>
                  <TouchableOpacity onPress={cancelRecording} style={styles.trashRecBtn} hitSlop={8}>
                    <Ionicons name="trash-outline" size={20} color="#EF4444" />
                  </TouchableOpacity>

                  <TouchableOpacity onPress={togglePauseRecording} style={styles.pauseRecBtn} hitSlop={8}>
                    <Ionicons
                      name={recPaused ? 'play' : 'pause'}
                      size={19}
                      color={recPaused ? Colors.primary : dark ? ChatDark.meta : '#54656F'}
                    />
                  </TouchableOpacity>

                  <View style={styles.recordingInfo}>
                    <Text style={[styles.recordingHint, dark && d.recordingHint, recPaused && styles.recordingHintPaused]}>
                      {recPaused ? t('متوقف مؤقتاً') : t('جاري تسجيل مقطع صوتي...')}
                    </Text>
                    <Text style={[styles.recordingTimer, dark && d.recordingTimer]}>{formatRecTime(recordSecs)}</Text>
                    {!recPaused && <View style={styles.recordingBlinkDot} />}
                  </View>
                </>
              ) : (
                <View style={styles.holdRow}>
                  <View style={styles.lockHint}>
                    <Ionicons name="chevron-up" size={14} color="#8696A0" />
                    <MaterialCommunityIcons name="lock-outline" size={13} color="#8696A0" />
                  </View>

                  <View style={styles.recordingInfo}>
                    <Text
                      style={[styles.cancelHint, dark && d.cancelHint, willCancel && styles.cancelHintActive]}
                      numberOfLines={1}
                    >
                      {willCancel ? t('اتركه للإلغاء') : t('اسحب للإلغاء')}
                    </Text>
                    <Ionicons
                      name={cancelSign > 0 ? 'arrow-forward' : 'arrow-back'}
                      size={14}
                      color={willCancel ? '#EF4444' : '#8696A0'}
                    />
                  </View>

                  <View style={styles.recordingInfo}>
                    <Text style={[styles.recordingTimer, dark && d.recordingTimer]}>{formatRecTime(recordSecs)}</Text>
                    <View style={styles.recordingBlinkDot} />
                  </View>
                </View>
              )}
            </View>
          ) : (
            <View style={[styles.composerPill, dark && d.composerPill]}>
              <View style={styles.leftInsideIcons}>
                <TouchableOpacity
                  onPress={onToggleEmoji}
                  style={styles.insideIconBtn}
                  hitSlop={6}
                >
                  <MaterialCommunityIcons
                    name={emojiOpen ? 'keyboard-outline' : 'emoticon-happy-outline'}
                    size={23}
                    color={dark ? ChatDark.meta : '#667781'}
                  />
                </TouchableOpacity>

                <TouchableOpacity
                  onPress={onOpenAttach}
                  style={styles.insideIconBtn}
                  hitSlop={6}
                >
                  <Ionicons
                    name="attach"
                    size={23}
                    color={dark ? ChatDark.meta : '#667781'}
                    style={{ transform: [{ rotate: '-45deg' }] }}
                  />
                </TouchableOpacity>

                {/* Keep mounted at fixed index so Fabric doesn't insert/remove
                    a sibling before TextInput on the first typed character. */}
                <TouchableOpacity
                  onPress={onOpenCameraQuick}
                  disabled={hasText}
                  style={[styles.insideIconBtn, hasText && styles.hiddenIconBtn]}
                  hitSlop={6}
                >
                  <Ionicons name="camera-outline" size={21} color={dark ? ChatDark.meta : '#667781'} />
                </TouchableOpacity>
              </View>

              <TextInput
                ref={inputRef}
                style={[styles.textInput, dark && d.textInput]}
                placeholder={t('اكتب رسالة...')}
                placeholderTextColor="#8696A0"
                defaultValue=""
                onChangeText={handleChangeText}
                onSelectionChange={handleSelectionChange}
                onFocus={handleInputFocus}
                onBlur={handleInputBlur}
                multiline
                textAlign={isRTL() ? 'right' : 'left'}
              />

              <TouchableOpacity
                onPress={onOpenQuickReplies}
                style={styles.insideIconBtn}
                hitSlop={6}
              >
                <MaterialCommunityIcons name="flash-outline" size={21} color={Colors.primaryDark} />
              </TouchableOpacity>
            </View>
          )}
        </View>
      </View>
    );
  }
);

export const ChatInputBar = memo(ChatInputBarInner);

const baseStyles = StyleSheet.create({
  pasteBar: {
    flexDirection: 'row',
    alignItems: 'center',
    marginHorizontal: 10,
    marginBottom: 6,
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    padding: 8,
    gap: 10,
    elevation: 4,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.15,
    shadowRadius: 6,
  },
  pasteIconBox: {
    width: 40,
    height: 40,
    borderRadius: 8,
    backgroundColor: '#E9EDEF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  pasteBody: {
    flex: 1,
    alignItems: 'flex-end',
  },
  pasteTitle: {
    fontSize: 13.5,
    fontWeight: '700',
    color: '#111B21',
  },
  pasteSub: {
    fontSize: 11.5,
    color: '#667781',
    marginTop: 1,
  },
  pasteBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: Colors.primary,
    borderRadius: 14,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  pasteBtnText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '700',
  },
  mentionPanel: {
    marginHorizontal: 10,
    marginBottom: 6,
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    overflow: 'hidden',
    elevation: 4,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.15,
    shadowRadius: 6,
  },
  mentionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 10,
    gap: 12,
  },
  mentionAvatar: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: Colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  mentionAvatarText: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '800',
  },
  mentionBody: {
    flex: 1,
    alignItems: 'flex-end',
  },
  mentionName: {
    fontSize: 14.5,
    fontWeight: '700',
    color: '#111B21',
  },
  mentionPhone: {
    fontSize: 12,
    color: '#667781',
    marginTop: 1,
    writingDirection: 'ltr',
  },
  mentionAdmin: {
    fontSize: 11,
    fontWeight: '700',
    color: Colors.primary,
  },
  barWrap: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    paddingHorizontal: 8,
    paddingTop: 6,
    gap: 6,
    backgroundColor: 'transparent',
  },
  composerPill: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'flex-end',
    backgroundColor: '#FFFFFF',
    borderRadius: 24,
    paddingHorizontal: 8,
    paddingVertical: 4,
    minHeight: 44,
    elevation: 2,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.08,
    shadowRadius: 2,
  },
  leftInsideIcons: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingBottom: 2,
  },
  insideIconBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },
  hiddenIconBtn: {
    display: 'none',
  },
  textInput: {
    flex: 1,
    color: '#111B21',
    fontSize: 15,
    maxHeight: 112,
    paddingHorizontal: 6,
    paddingTop: 7,
    paddingBottom: 7,
    writingDirection: 'auto',
  },
  sendFab: {
    width: 45,
    height: 45,
    borderRadius: 22.5,
    backgroundColor: Colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
    elevation: 3,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1.5 },
    shadowOpacity: 0.18,
    shadowRadius: 2.5,
  },
  recordingPill: {
    flex: 1,
    height: 45,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#FFFFFF',
    borderRadius: 23,
    paddingHorizontal: 12,
    elevation: 2,
  },
  trashRecBtn: {
    padding: 4,
  },
  pauseRecBtn: {
    padding: 4,
    width: 32,
    alignItems: 'center',
    justifyContent: 'center',
  },
  recordingHintPaused: {
    color: '#B45309',
    fontWeight: '700',
  },
  recordingInfo: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  recordingBlinkDot: {
    width: 9,
    height: 9,
    borderRadius: 5,
    backgroundColor: '#EF4444',
  },
  recordingTimer: {
    fontSize: 15,
    fontWeight: '800',
    color: '#111B21',
  },
  recordingHint: {
    fontSize: 12.5,
    color: '#667781',
  },
  holdRow: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  lockHint: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    opacity: 0.9,
  },
  cancelHint: {
    fontSize: 12.5,
    fontWeight: '700',
    color: '#8696A0',
  },
  cancelHintActive: {
    color: '#EF4444',
  },
});

// WhatsApp dark-theme overrides — waDark wallpaper on.
const baseD = StyleSheet.create({
  cancelHint: { color: ChatDark.meta },
  composerPill: { backgroundColor: ChatDark.surface },
  recordingPill: { backgroundColor: ChatDark.surface },
  textInput: { color: ChatDark.text },
  recordingTimer: { color: ChatDark.text },
  recordingHint: { color: ChatDark.meta },
  pasteBar: { backgroundColor: ChatDark.surface },
  pasteIconBox: { backgroundColor: ChatDark.surfaceAlt },
  pasteTitle: { color: ChatDark.text },
  pasteSub: { color: ChatDark.meta },
  mentionPanel: { backgroundColor: ChatDark.surface },
  mentionName: { color: ChatDark.text },
  mentionPhone: { color: ChatDark.meta },
});
