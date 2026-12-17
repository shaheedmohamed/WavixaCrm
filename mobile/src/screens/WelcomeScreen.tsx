/* eslint-disable react-hooks/immutability --
   Reanimated `leaving` shared value is driven inside the finish callback. */
import React, { useCallback, useEffect } from 'react';
import { useDarkMode } from '../hooks/useDarkMode';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  Image,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Image as ExpoImage } from 'expo-image';
import { MaterialCommunityIcons, Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import ReAnimated, {
  Easing,
  Extrapolation,
  interpolate,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';
import { useAuth } from '../context/AuthContext';
import { Colors, ChatDark} from '../constants/theme';
import { dirIcon, t, useDirStyles } from '../services/i18n';

interface WelcomeScreenProps {
  onContinue: () => void;
}

const AUTO_CONTINUE_MS = 2800;
const PROGRESS_WIDTH = 148;

/** Same staggered fade-up driver as the login screen. */
const Reveal: React.FC<{
  progress: SharedValue<number>;
  at: number;
  style?: StyleProp<ViewStyle>;
  children: React.ReactNode;
}> = ({ progress, at, style, children }) => {
  const anim = useAnimatedStyle(() => ({
    opacity: interpolate(progress.value, [at, at + 0.34], [0, 1], Extrapolation.CLAMP),
    transform: [
      { translateY: interpolate(progress.value, [at, at + 0.48], [20, 0], Extrapolation.CLAMP) },
    ],
  }));
  return <ReAnimated.View style={[anim, style]}>{children}</ReAnimated.View>;
};

export const WelcomeScreen: React.FC<WelcomeScreenProps> = ({ onContinue }) => {
  const dl = useDirStyles(baseDl);
  const styles = useDirStyles(baseStyles);
  const { user, isAgent } = useAuth();
  const insets = useSafeAreaInsets();
  const dark = useDarkMode();

  const intro = useSharedValue(0);
  const countdown = useSharedValue(0);
  const leaving = useSharedValue(0);

  const finish = useCallback(() => {
    leaving.value = withTiming(1, { duration: 180 }, (done) => {
      if (done) runOnJS(onContinue)();
    });
  }, [leaving, onContinue]);

  useEffect(() => {
    intro.value = withTiming(1, { duration: 700, easing: Easing.out(Easing.cubic) });
    countdown.value = withTiming(1, {
      duration: AUTO_CONTINUE_MS,
      easing: Easing.linear,
    });
    const timer = setTimeout(() => {
      finish();
    }, AUTO_CONTINUE_MS);
    return () => clearTimeout(timer);
  }, [intro, countdown, finish]);

  const avatarPop = useAnimatedStyle(() => ({
    transform: [
      {
        scale: interpolate(intro.value, [0, 0.55], [0.55, 1], Extrapolation.CLAMP),
      },
    ],
    opacity: interpolate(intro.value, [0, 0.3], [0, 1], Extrapolation.CLAMP),
  }));

  const contentFade = useAnimatedStyle(() => ({
    opacity: 1 - leaving.value,
  }));

  const progressFill = useAnimatedStyle(() => ({
    width: interpolate(countdown.value, [0, 1], [0, PROGRESS_WIDTH], Extrapolation.CLAMP),
  }));

  const roleLabel = isAgent ? t('موظف خدمة العملاء') : t('مدير النظام');
  const firstName = user?.name?.trim().split(/\s+/)[0];

  return (
    <LinearGradient
      colors={[Colors.primaryMuted, Colors.headerBg, Colors.headerBgDark]}
      start={{ x: 0.15, y: 0 }}
      end={{ x: 0.85, y: 1 }}
      style={styles.container}
    >
      <View style={styles.circleA} pointerEvents="none" />
      <View style={styles.circleB} pointerEvents="none" />

      <ReAnimated.View
        style={[
          styles.content,
          contentFade,
          { paddingTop: insets.top + 18, paddingBottom: Math.max(insets.bottom + 26, 34) },
        ]}
      >
        {/* Brand mark */}
        <Reveal progress={intro} at={0} style={styles.brandRow}>
          <Image source={require('../../assets/logo.png')} style={styles.brandIcon} />
          <Text style={styles.brandText}>CareBot</Text>
        </Reveal>

        <View style={styles.center}>
          {/* Avatar */}
          <ReAnimated.View style={[styles.avatarWrap, avatarPop]}>
            {user?.avatar ? (
              <ExpoImage source={{ uri: user.avatar }} style={styles.avatar} />
            ) : (
              <View style={styles.avatarPlaceholder}>
                <Text style={styles.avatarLetter}>
                  {firstName ? firstName.charAt(0).toUpperCase() : 'C'}
                </Text>
              </View>
            )}
          </ReAnimated.View>

          {/* Greeting */}
          <Reveal progress={intro} at={0.22}>
            <Text style={styles.greeting}>{t('أهلاً بك')}</Text>
          </Reveal>
          <Reveal progress={intro} at={0.3}>
            <Text style={styles.userName}>{user?.name || t('فريق CareBot')}</Text>
          </Reveal>

          {/* Role chip */}
          <Reveal progress={intro} at={0.4} style={styles.roleChip}>
            <MaterialCommunityIcons name="account-badge" size={15} color="#FFFFFF" />
            <Text style={styles.roleText}>{roleLabel}</Text>
          </Reveal>

          {user?.group_name ? (
            <Reveal progress={intro} at={0.48}>
              <Text style={styles.caption}>{user.group_name}</Text>
            </Reveal>
          ) : null}

          {isAgent && user?.max_active_chats ? (
            <Reveal progress={intro} at={0.54}>
              <Text style={styles.caption}>
                {t('تقدر تتابع حتى')} {user.max_active_chats} {t('محادثة في نفس الوقت')}
              </Text>
            </Reveal>
          ) : null}
        </View>

        {/* Continue */}
        <Reveal progress={intro} at={0.58} style={styles.footer}>
          <TouchableOpacity
            style={[styles.continueButton, dark && dl.continueButton]}
            onPress={() => finish()}
            activeOpacity={0.85}
          >
            <Ionicons name={dirIcon('arrow-back', 'arrow-forward')} size={18} color={Colors.headerBg} />
            <Text style={styles.continueText}>{t('الدخول إلى المحادثات')}</Text>
          </TouchableOpacity>

          {/* Auto-advance progress */}
          <View style={styles.progressTrack}>
            <ReAnimated.View style={[styles.progressFill, dark && dl.progressFill, progressFill]} />
          </View>
        </Reveal>
      </ReAnimated.View>
    </LinearGradient>
  );
};

const baseStyles = StyleSheet.create({
  container: {
    flex: 1,
  },
  circleA: {
    position: 'absolute',
    top: -80,
    left: -70,
    width: 240,
    height: 240,
    borderRadius: 120,
    backgroundColor: 'rgba(255, 255, 255, 0.06)',
  },
  circleB: {
    position: 'absolute',
    bottom: -60,
    right: -50,
    width: 190,
    height: 190,
    borderRadius: 95,
    backgroundColor: 'rgba(255, 255, 255, 0.05)',
  },
  content: {
    flex: 1,
    alignItems: 'center',
    paddingHorizontal: 28,
  },
  brandRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  brandIcon: {
    width: 26,
    height: 26,
    borderRadius: 13,
    resizeMode: 'contain',
  },
  brandText: {
    color: 'rgba(255, 255, 255, 0.85)',
    fontSize: 15,
    fontWeight: '700',
    letterSpacing: 0.4,
  },
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarWrap: {
    marginBottom: 22,
  },
  avatar: {
    width: 96,
    height: 96,
    borderRadius: 48,
    borderWidth: 3,
    borderColor: 'rgba(255, 255, 255, 0.35)',
  },
  avatarPlaceholder: {
    width: 96,
    height: 96,
    borderRadius: 48,
    backgroundColor: 'rgba(255, 255, 255, 0.18)',
    borderWidth: 3,
    borderColor: 'rgba(255, 255, 255, 0.35)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarLetter: {
    color: '#FFFFFF',
    fontSize: 36,
    fontWeight: '800',
  },
  greeting: {
    fontSize: 15,
    color: 'rgba(255, 255, 255, 0.72)',
    fontWeight: '600',
    textAlign: 'center',
    marginBottom: 3,
  },
  userName: {
    fontSize: 26,
    fontWeight: '800',
    color: '#FFFFFF',
    textAlign: 'center',
    marginBottom: 14,
  },
  roleChip: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 6,
    backgroundColor: 'rgba(255, 255, 255, 0.16)',
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 16,
    marginBottom: 12,
  },
  roleText: {
    color: '#FFFFFF',
    fontSize: 12.5,
    fontWeight: '700',
  },
  caption: {
    fontSize: 12,
    color: 'rgba(255, 255, 255, 0.62)',
    fontWeight: '600',
    textAlign: 'center',
    marginTop: 4,
  },
  footer: {
    alignSelf: 'stretch',
    alignItems: 'center',
  },
  continueButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#FFFFFF',
    borderRadius: 15,
    height: 52,
    alignSelf: 'stretch',
    gap: 8,
    shadowColor: '#02281E',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.3,
    shadowRadius: 12,
    elevation: 6,
  },
  continueText: {
    color: Colors.headerBg,
    fontSize: 14.5,
    fontWeight: '800',
  },
  progressTrack: {
    width: PROGRESS_WIDTH,
    height: 3,
    borderRadius: 2,
    backgroundColor: 'rgba(255, 255, 255, 0.22)',
    marginTop: 20,
    overflow: 'hidden',
  },
  progressFill: {
    height: 3,
    borderRadius: 2,
    backgroundColor: '#FFFFFF',
  },
});

// «الوضع الداكن» — نفس ChatDark palette المستخدمة في الشات والرئيسية.
const baseDl = StyleSheet.create({
  continueButton: { backgroundColor: ChatDark.surface },
  progressFill: { backgroundColor: ChatDark.surface },
});
