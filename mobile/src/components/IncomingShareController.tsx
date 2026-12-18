import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Modal,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useShareIntentContext } from 'expo-share-intent';
import { MediaComposerModal, type PendingMedia } from './MediaComposerModal';
import { ShareTargetPickerModal } from './ShareTargetPickerModal';
import { StatusComposer } from './StatusComposer';
import { useAuth } from '../context/AuthContext';
import { useDarkMode } from '../hooks/useDarkMode';
import { normalizeIncomingShare, type IncomingSharePayload } from '../services/incomingShare';
import { chatService } from '../services/chatService';
import { requestOpenConversation } from '../services/pushNav';
import { Conversation, MediaEditSpec } from '../types/crm';
import { ChatDark, Colors } from '../constants/theme';
import { t, tf, useDirStyles } from '../services/i18n';

type ShareStage = 'idle' | 'picker' | 'chat-composer' | 'status-composer' | 'sending';

type ShareJob =
  | {
      kind: 'media';
      file: PendingMedia;
      caption: string;
      editSpec: MediaEditSpec | null;
      clientBase: string;
    }
  | {
      kind: 'text';
      text: string;
      clientBase: string;
    };

interface ShareProgress {
  done: number;
  total: number;
  pct: number;
  label: string;
}

const clientBase = () =>
  `shr_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

const targetTitle = (c: Conversation) =>
  c.contact_name ||
  (c.contact_username ? `@${c.contact_username}` : null) ||
  (c.contact_phone ? `+${c.contact_phone}` : t('عميل واتساب'));

const sendErrorText = (e: any) =>
  e?.response?.data?.message || e?.message || t('فشل الإرسال');

export const IncomingShareController: React.FC = () => {
  const styles = useDirStyles(baseStyles);
  const dl = useDirStyles(baseDl);
  const dark = useDarkMode();
  const { token, user } = useAuth();
  const {
    hasShareIntent,
    shareIntent,
    resetShareIntent,
    error: shareError,
  } = useShareIntentContext();

  const [stage, setStage] = useState<ShareStage>('idle');
  const [payload, setPayload] = useState<IncomingSharePayload | null>(null);
  const [targets, setTargets] = useState<Conversation[]>([]);
  const [fileIndex, setFileIndex] = useState(0);
  const [progress, setProgress] = useState<ShareProgress | null>(null);
  const jobsRef = useRef<ShareJob[]>([]);
  const sendingRef = useRef(false);

  const clearFlow = (clearNative = true) => {
    jobsRef.current = [];
    sendingRef.current = false;
    setPayload(null);
    setTargets([]);
    setFileIndex(0);
    setProgress(null);
    setStage('idle');
    if (clearNative) resetShareIntent();
  };

  useEffect(() => {
    if (!token || !user || !hasShareIntent) return;
    if (stage !== 'idle') return;
    const normalized = normalizeIncomingShare(shareIntent);
    if (!normalized) {
      Alert.alert(t('تنبيه'), t('لم يتم العثور على محتوى صالح للمشاركة'));
      resetShareIntent();
      return;
    }
    const timer = setTimeout(() => {
      jobsRef.current = [];
      setTargets([]);
      setFileIndex(0);
      setPayload(normalized);
      setStage('picker');
    }, 0);
    return () => clearTimeout(timer);
  }, [hasShareIntent, shareIntent, token, user, stage, resetShareIntent]);

  useEffect(() => {
    if (!shareError || !token || !user) return;
    Alert.alert(t('خطأ في المشاركة'), shareError);
    resetShareIntent();
  }, [shareError, token, user, resetShareIntent]);

  const executeJobs = async (jobs: ShareJob[], targetList: Conversation[]) => {
    if (sendingRef.current || jobs.length === 0 || targetList.length === 0) return;
    sendingRef.current = true;
    const total = jobs.length * targetList.length;
    let done = 0;
    const errors: string[] = [];
    setStage('sending');
    setProgress({ done, total, pct: 0, label: '' });

    for (const job of jobs) {
      for (const conv of targetList) {
        const label = targetTitle(conv);
        setProgress({ done, total, pct: 0, label });
        try {
          if (job.kind === 'text') {
            const res = await chatService.sendMessage(
              conv.id,
              job.text,
              null,
              undefined,
              null,
              `${job.clientBase}_c${conv.id}`
            );
            if (res?.success === false) throw new Error(res?.message || t('فشل الإرسال'));
          } else {
            const res = await chatService.sendMedia(
              conv.id,
              {
                uri: job.file.uri,
                name: job.file.name,
                mimeType: job.file.mimeType,
              },
              job.file.type,
              {
                caption: job.caption || undefined,
                editSpec: job.editSpec,
                clientRef: `${job.clientBase}_c${conv.id}`,
                onUploadProgress: (pct) => {
                  setProgress((prev) =>
                    prev ? { ...prev, pct, label } : prev
                  );
                },
              }
            );
            if (res?.success === false) throw new Error(res?.message || t('فشل الإرسال'));
          }
        } catch (e: any) {
          errors.push(`${label}: ${sendErrorText(e)}`);
        } finally {
          done += 1;
          setProgress({ done, total, pct: 0, label });
        }
      }
    }

    sendingRef.current = false;
    const okCount = total - errors.length;
    const singleTarget = targetList.length === 1 ? targetList[0] : null;
    clearFlow();

    if (okCount === total && singleTarget) {
      requestOpenConversation(singleTarget.id);
      return;
    }

    if (okCount === total) {
      Alert.alert(t('تم'), tf('تمت المشاركة مع {} محادثة', targetList.length));
    } else if (okCount > 0) {
      Alert.alert(
        t('تم جزئياً'),
        tf('تم إرسال {} من {} بنجاح', okCount, total) +
          (errors.length ? `\n\n${errors.slice(0, 3).join('\n')}` : '')
      );
    } else {
      Alert.alert(t('فشل'), errors[0] || t('تعذر إرسال المحتوى'));
    }
  };

  const beginChatTargets = (list: Conversation[]) => {
    if (!payload || list.length === 0) return;
    setTargets(list);
    jobsRef.current = [];
    if (!payload.files.length && payload.text) {
      const job: ShareJob = {
        kind: 'text',
        text: payload.text,
        clientBase: clientBase(),
      };
      jobsRef.current = [job];
      void executeJobs([job], list);
      return;
    }
    setFileIndex(0);
    setStage('chat-composer');
  };

  const beginStatus = () => {
    if (!payload) return;
    if (!payload.files.length) {
      if (!payload.text) return;
      setFileIndex(0);
      setStage('status-composer');
      return;
    }

    const supported = payload.files.filter((file) =>
      file.type === 'image' || file.type === 'video' || file.type === 'audio' || file.type === 'voice'
    );
    if (!supported.length) {
      Alert.alert(t('تنبيه'), t('هذا النوع من الملفات لا يمكن نشره كحالة، لكن يمكن إرساله في محادثة'));
      return;
    }
    if (supported.length !== payload.files.length) {
      Alert.alert(t('تنبيه'), t('سيتم تخطي ملفات المستندات لأنها لا تدعم النشر كحالة'));
    }
    setPayload({ ...payload, files: supported });
    setFileIndex(0);
    setStage('status-composer');
  };

  const handleComposerSend = (caption: string, editSpec: MediaEditSpec | null) => {
    const file = payload?.files[fileIndex];
    if (!payload || !file || targets.length === 0) return;
    const job: ShareJob = {
      kind: 'media',
      file,
      caption,
      editSpec,
      clientBase: clientBase(),
    };
    const jobs = [...jobsRef.current, job];
    jobsRef.current = jobs;
    if (fileIndex + 1 < payload.files.length) {
      setFileIndex(fileIndex + 1);
      return;
    }
    void executeJobs(jobs, targets);
  };

  const currentFile = payload?.files[fileIndex] || null;
  const statusFile = currentFile;
  const statusMedia = statusFile
    ? {
        uri: statusFile.uri,
        name: statusFile.name,
        mimeType: statusFile.mimeType,
        kind: (statusFile.type === 'audio' || statusFile.type === 'voice'
          ? 'voice'
          : statusFile.type) as 'image' | 'video' | 'voice',
      }
    : null;
  const recipientName = targets.length === 1
    ? targetTitle(targets[0])
    : tf('{} محادثات', targets.length);

  if (!token || !user) return null;

  return (
    <>
      {payload && stage === 'picker' ? (
        <ShareTargetPickerModal
          visible
          files={payload.files}
          text={payload.text}
          onClose={() => clearFlow()}
          onStatusPick={beginStatus}
          onTargetsPick={beginChatTargets}
        />
      ) : null}

      {payload && currentFile && stage === 'chat-composer' ? (
        <MediaComposerModal
          media={currentFile}
          recipientName={recipientName}
          queueIndex={fileIndex}
          queueLength={payload.files.length}
          onClose={() => clearFlow()}
          onSend={handleComposerSend}
        />
      ) : null}

      {payload && stage === 'status-composer' ? (
        <StatusComposer
          key={statusMedia ? `${statusMedia.uri}-${fileIndex}` : 'shared-text-status'}
          visible
          mode={statusMedia ? 'media' : 'text'}
          privacy={null}
          initialMedia={statusMedia}
          initialText={statusMedia ? null : payload.text}
          closeOnPosted={false}
          onClose={() => clearFlow()}
          onPosted={() => {
            if (statusMedia && fileIndex + 1 < payload.files.length) {
              setFileIndex(fileIndex + 1);
              return;
            }
            clearFlow();
            Alert.alert(t('تم'), t('تم نشر الحالة'));
          }}
        />
      ) : null}

      <Modal visible={stage === 'sending' && !!progress} transparent animationType="fade">
        <View style={styles.progressBackdrop}>
          <View style={[styles.progressCard, dark && dl.progressCard]}>
            <View style={styles.progressIcon}>
              <Ionicons name="share-social" size={22} color="#FFFFFF" />
            </View>
            <Text style={[styles.progressTitle, dark && dl.progressTitle]}>{t('جاري المشاركة')}</Text>
            <Text style={[styles.progressLabel, dark && dl.progressLabel]} numberOfLines={1}>
              {progress?.label || t('تجهيز الملفات')}
            </Text>
            <View style={[styles.progressTrack, dark && dl.progressTrack]}>
              <View
                style={[
                  styles.progressFill,
                  {
                    width: `${progress && progress.total
                      ? Math.min(100, Math.round(((progress.done + (progress.pct / 100)) / progress.total) * 100))
                      : 0}%`,
                  },
                ]}
              />
            </View>
            <Text style={[styles.progressCount, dark && dl.progressCount]}>
              {progress ? `${Math.min(progress.done + 1, progress.total)} / ${progress.total}` : ''}
              {progress?.pct ? ` • ${progress.pct}%` : ''}
            </Text>
            <ActivityIndicator size="small" color={Colors.primary} style={{ marginTop: 12 }} />
          </View>
        </View>
      </Modal>
    </>
  );
};

const baseStyles = StyleSheet.create({
  progressBackdrop: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0,0,0,0.52)',
    paddingHorizontal: 30,
  },
  progressCard: {
    width: '100%',
    maxWidth: 330,
    borderRadius: 20,
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    paddingHorizontal: 22,
    paddingVertical: 22,
  },
  progressIcon: {
    width: 46,
    height: 46,
    borderRadius: 23,
    backgroundColor: Colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 12,
  },
  progressTitle: {
    fontSize: 16,
    fontWeight: '800',
    color: '#111B21',
  },
  progressLabel: {
    marginTop: 5,
    fontSize: 12.5,
    color: '#667781',
    maxWidth: '100%',
  },
  progressTrack: {
    width: '100%',
    height: 5,
    borderRadius: 3,
    overflow: 'hidden',
    backgroundColor: '#E7ECEF',
    marginTop: 15,
  },
  progressFill: {
    height: 5,
    borderRadius: 3,
    backgroundColor: Colors.primary,
  },
  progressCount: {
    marginTop: 7,
    fontSize: 11.5,
    fontWeight: '700',
    color: '#667781',
    fontVariant: ['tabular-nums'],
  },
});

const baseDl = StyleSheet.create({
  progressCard: { backgroundColor: ChatDark.surface },
  progressTitle: { color: ChatDark.text },
  progressLabel: { color: ChatDark.textSub },
  progressTrack: { backgroundColor: ChatDark.insetBg },
  progressCount: { color: ChatDark.meta },
});
