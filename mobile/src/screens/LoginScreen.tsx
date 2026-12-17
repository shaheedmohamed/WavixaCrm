/* eslint-disable react-hooks/immutability --
   Reanimated shared values (shake/btnScale) are driven inside callbacks. */
import React, { useCallback, useEffect, useState } from 'react';
import { useDarkMode } from '../hooks/useDarkMode';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  ActivityIndicator,
  ScrollView,
  Image,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { KeyboardAwareScrollView } from 'react-native-keyboard-controller';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import * as Application from 'expo-application';
import ReAnimated, {
  Easing,
  Extrapolation,
  interpolate,
  useAnimatedStyle,
  useSharedValue,
  withSequence,
  withSpring,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';
import { useAuth } from '../context/AuthContext';
import { SupportModal } from '../components/SupportModal';
import { HAS_KEYBOARD_SYNC, KeyboardSafeView } from '../components/KeyboardSafeView';
import { Colors, ChatDark} from '../constants/theme';
import { isRTL, t, useDirStyles } from '../services/i18n';

interface LoginScreenProps {
  onLoginSuccess: () => void;
}

/**
 * The app runs edge-to-edge (edgeToEdgeEnabled=true) so Android never
 * resizes the window for the IME — keyboard avoidance must come from real
 * insets. KeyboardAwareScrollView pads by the actual keyboard height AND
 * scrolls the focused input above it; its "insets" mode clips instead of
 * reflowing so nothing jumps focus mid-animation. Fallback path (Expo Go,
 * no turbo module) keeps the old ScrollView inside KeyboardSafeView.
 */
const ScrollShell: React.FC<{
  dark: boolean;
  bottomPad: number;
  children: React.ReactNode;
}> = ({ dark, bottomPad, children }) => {
  const dl = useDirStyles(baseDl);
  const styles = useDirStyles(baseStyles);
  const sharedProps = {
    contentContainerStyle: [styles.scrollContent, { paddingBottom: bottomPad }] as StyleProp<ViewStyle>,
    keyboardShouldPersistTaps: 'handled' as const,
    showsVerticalScrollIndicator: false,
  };
  if (HAS_KEYBOARD_SYNC) {
    return (
      <KeyboardAwareScrollView
        style={[styles.container, dark && dl.container]}
        bottomOffset={28}
        {...sharedProps}
      >
        {children}
      </KeyboardAwareScrollView>
    );
  }
  return (
    <KeyboardSafeView style={[styles.container, dark && dl.container]}>
      <ScrollView {...sharedProps}>{children}</ScrollView>
    </KeyboardSafeView>
  );
};

/** Staggered fade-up driven by the single `intro` shared value — `at` is the
 *  element's start point on the 0→1 timeline. */
const Reveal: React.FC<{
  progress: SharedValue<number>;
  at: number;
  style?: StyleProp<ViewStyle>;
  children: React.ReactNode;
}> = ({ progress, at, style, children }) => {
  const anim = useAnimatedStyle(() => ({
    opacity: interpolate(progress.value, [at, at + 0.34], [0, 1], Extrapolation.CLAMP),
    transform: [
      { translateY: interpolate(progress.value, [at, at + 0.48], [22, 0], Extrapolation.CLAMP) },
    ],
  }));
  return <ReAnimated.View style={[anim, style]}>{children}</ReAnimated.View>;
};

export const LoginScreen: React.FC<LoginScreenProps> = ({ onLoginSuccess }) => {
  const dl = useDirStyles(baseDl);
  const styles = useDirStyles(baseStyles);
  const insets = useSafeAreaInsets();
  const dark = useDarkMode();
  const { login } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [focused, setFocused] = useState<'email' | 'password' | null>(null);
  const [supportVisible, setSupportVisible] = useState(false);

  const intro = useSharedValue(0);
  const shake = useSharedValue(0);
  const btnScale = useSharedValue(1);

  useEffect(() => {
    intro.value = withTiming(1, { duration: 750, easing: Easing.out(Easing.cubic) });
  }, [intro]);

  const triggerShake = useCallback(() => {
    shake.value = 0;
    shake.value = withSequence(
      withTiming(-10, { duration: 55 }),
      withTiming(10, { duration: 55 }),
      withTiming(-7, { duration: 50 }),
      withTiming(7, { duration: 50 }),
      withTiming(-3, { duration: 45 }),
      withTiming(0, { duration: 40 })
    );
  }, [shake]);

  const shakeStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: shake.value }],
  }));

  const btnAnimStyle = useAnimatedStyle(() => ({
    transform: [{ scale: btnScale.value }],
  }));

  const handleSubmit = async () => {
    if (!email.trim() || !password) {
      setError(t('يرجى إدخال البريد الإلكتروني وكلمة المرور'));
      triggerShake();
      return;
    }

    setLoading(true);
    setError('');

    const res = await login(email.trim(), password);
    setLoading(false);

    if (res.success) {
      onLoginSuccess();
    } else {
      setError(res.message || t('بيانات الدخول غير صحيحة'));
      triggerShake();
    }
  };

  const canSubmit = email.trim().length > 0 && password.length > 0;
  const appVersion = Application.nativeApplicationVersion;

  return (
    <View style={styles.safeArea}>
      <ScrollShell dark={dark} bottomPad={Math.max(insets.bottom + 20, 30)}>
          {/* Brand header — diagonal brand gradient + soft decorative circles */}
          <LinearGradient
            colors={[Colors.primaryMuted, Colors.headerBg, Colors.headerBgDark]}
            start={{ x: 0.1, y: 0 }}
            end={{ x: 0.9, y: 1 }}
            style={[styles.topCard, { paddingTop: Math.max(insets.top + 16, 40) }]}
          >
            <View style={styles.circleA} pointerEvents="none" />
            <View style={styles.circleB} pointerEvents="none" />
            <View style={styles.ring} pointerEvents="none" />

            <Reveal progress={intro} at={0} style={styles.logoWrap}>
              <View style={[styles.logoTile, dark && dl.logoTile]}>
                <Image source={require('../../assets/logo.png')} style={styles.logoImg} />
              </View>
              <Text style={styles.brandName}>CareBot</Text>
              <Text style={styles.tagline}>{t('منصة خدمة عملاء واتساب')}</Text>
            </Reveal>
          </LinearGradient>

          {/* Form */}
          <View style={[styles.formContainer, dark && dl.formContainer]}>
            <Reveal progress={intro} at={0.16}>
              <Text style={[styles.welcomeTitle, dark && dl.welcomeTitle]}>{t('مرحباً بك')}</Text>
              <Text style={[styles.welcomeSub, dark && dl.welcomeSub]}>{t('سجّل دخولك لمتابعة محادثات عملائك')}</Text>
            </Reveal>

            <ReAnimated.View style={shakeStyle}>
              {error ? (
                <View style={[styles.errorBox, dark && dl.errorBox]}>
                  <Ionicons name="alert-circle" size={18} color="#EF4444" />
                  <Text style={styles.errorText}>{error}</Text>
                </View>
              ) : null}

              {/* Email field */}
              <Reveal progress={intro} at={0.26}>
                <Text style={[styles.label, dark && dl.label]}>{t('البريد الإلكتروني')}</Text>
                <View style={[styles.inputWrap, dark && dl.inputWrap, focused === 'email' && (dark ? dl.inputWrapFocused : styles.inputWrapFocused)]}>
                  <Ionicons
                    name="mail-outline"
                    size={19}
                    color={focused === 'email' ? Colors.primary : '#8696A0'}
                    style={styles.inputIcon}
                  />
                  <TextInput
                    style={[styles.input, dark && dl.input]}
                    placeholder="name@carebot.com"
                    placeholderTextColor="#A7B3BA"
                    keyboardType="email-address"
                    autoCapitalize="none"
                    value={email}
                    onChangeText={setEmail}
                    onFocus={() => setFocused('email')}
                    onBlur={() => setFocused(null)}
                    textAlign={isRTL() ? 'right' : 'left'}
                  />
                </View>
              </Reveal>

              {/* Password field */}
              <Reveal progress={intro} at={0.34}>
                <Text style={[styles.label, dark && dl.label]}>{t('كلمة المرور')}</Text>
                <View style={[styles.inputWrap, dark && dl.inputWrap, focused === 'password' && (dark ? dl.inputWrapFocused : styles.inputWrapFocused)]}>
                  <Ionicons
                    name="lock-closed-outline"
                    size={19}
                    color={focused === 'password' ? Colors.primary : '#8696A0'}
                    style={styles.inputIcon}
                  />
                  <TextInput
                    style={[styles.input, dark && dl.input]}
                    placeholder="••••••••"
                    placeholderTextColor="#A7B3BA"
                    secureTextEntry={!showPassword}
                    value={password}
                    onChangeText={setPassword}
                    onFocus={() => setFocused('password')}
                    onBlur={() => setFocused(null)}
                    onSubmitEditing={handleSubmit}
                    textAlign={isRTL() ? 'right' : 'left'}
                  />
                  <TouchableOpacity
                    onPress={() => setShowPassword(!showPassword)}
                    style={styles.eyeBtn}
                    hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                  >
                    <Ionicons
                      name={showPassword ? 'eye-off-outline' : 'eye-outline'}
                      size={19}
                      color={dark ? ChatDark.meta : '#8696A0'}
                    />
                  </TouchableOpacity>
                </View>
              </Reveal>

              {/* Submit button */}
              <Reveal progress={intro} at={0.44}>
                <ReAnimated.View style={btnAnimStyle}>
                  <TouchableOpacity
                    style={[styles.submitButton, !canSubmit && styles.submitButtonDim, loading && styles.submitButtonDisabled]}
                    onPress={handleSubmit}
                    onPressIn={() => {
                      btnScale.value = withSpring(0.965, { damping: 15, stiffness: 320 });
                    }}
                    onPressOut={() => {
                      btnScale.value = withSpring(1, { damping: 15, stiffness: 320 });
                    }}
                    disabled={loading}
                    activeOpacity={0.85}
                  >
                    {loading ? (
                      <ActivityIndicator color="#FFFFFF" size="small" />
                    ) : (
                      <Text style={styles.submitText}>{t('تسجيل الدخول')}</Text>
                    )}
                  </TouchableOpacity>
                </ReAnimated.View>
              </Reveal>
            </ReAnimated.View>

            <Reveal progress={intro} at={0.54}>
              <TouchableOpacity
                style={styles.supportRow}
                onPress={() => setSupportVisible(true)}
                activeOpacity={0.7}
              >
                <Ionicons name="headset-outline" size={16} color={Colors.secondary} />
                <Text style={styles.supportText}>{t('مش قادر تدخل؟ تواصل مع دعم التطبيق')}</Text>
              </TouchableOpacity>
            </Reveal>

            {appVersion ? (
              <Reveal progress={intro} at={0.62}>
                <Text style={styles.versionText}>CareBot · v{appVersion}</Text>
              </Reveal>
            ) : null}
          </View>
      </ScrollShell>

      <SupportModal visible={supportVisible} onClose={() => setSupportVisible(false)} />
    </View>
  );
};

const baseStyles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: Colors.headerBg,
  },
  container: {
    flex: 1,
    backgroundColor: '#FFFFFF',
  },
  scrollContent: {
    flexGrow: 1,
  },
  topCard: {
    paddingTop: 40,
    paddingBottom: 42,
    alignItems: 'center',
    justifyContent: 'center',
    borderBottomLeftRadius: 30,
    borderBottomRightRadius: 30,
    overflow: 'hidden',
  },
  circleA: {
    position: 'absolute',
    top: -70,
    right: -60,
    width: 210,
    height: 210,
    borderRadius: 105,
    backgroundColor: 'rgba(255, 255, 255, 0.07)',
  },
  circleB: {
    position: 'absolute',
    bottom: -50,
    left: -40,
    width: 150,
    height: 150,
    borderRadius: 75,
    backgroundColor: 'rgba(255, 255, 255, 0.05)',
  },
  ring: {
    position: 'absolute',
    bottom: 24,
    right: -34,
    width: 104,
    height: 104,
    borderRadius: 52,
    borderWidth: 14,
    borderColor: 'rgba(255, 255, 255, 0.06)',
  },
  logoWrap: {
    alignItems: 'center',
  },
  logoTile: {
    width: 88,
    height: 88,
    borderRadius: 26,
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#02281E',
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.35,
    shadowRadius: 18,
    elevation: 10,
  },
  logoImg: {
    width: 66,
    height: 66,
    borderRadius: 33,
    resizeMode: 'contain',
  },
  brandName: {
    color: '#FFFFFF',
    fontSize: 25,
    fontWeight: '800',
    letterSpacing: 0.4,
    marginTop: 14,
  },
  tagline: {
    color: 'rgba(255, 255, 255, 0.72)',
    fontSize: 13,
    fontWeight: '600',
    marginTop: 3,
  },
  formContainer: {
    flex: 1,
    backgroundColor: '#FFFFFF',
    paddingHorizontal: 24,
    paddingTop: 30,
  },
  welcomeTitle: {
    fontSize: 22,
    fontWeight: '800',
    color: '#111B21',
    textAlign: 'right',
    marginBottom: 4,
  },
  welcomeSub: {
    fontSize: 12.5,
    color: '#667781',
    textAlign: 'right',
    lineHeight: 18,
    marginBottom: 22,
  },
  errorBox: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    backgroundColor: '#FEE2E2',
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 10,
    marginBottom: 16,
    gap: 8,
  },
  errorText: {
    color: '#EF4444',
    fontSize: 12.5,
    fontWeight: '600',
    flex: 1,
    textAlign: 'right',
  },
  label: {
    fontSize: 13,
    fontWeight: '700',
    color: '#54656F',
    marginBottom: 7,
    textAlign: 'right',
  },
  inputWrap: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    backgroundColor: '#F8FAFB',
    borderWidth: 1.5,
    borderColor: '#E2E8F0',
    borderRadius: 14,
    paddingHorizontal: 13,
    height: 50,
    marginBottom: 15,
    // elevation/shadow must stay CONSTANT: toggling them on focus reorders
    // the Android z-axis mid-layout, drops the EditText's native focus, and
    // focus traversal lands on the first field (email) — password taps
    // "jumped" to email.
    shadowColor: Colors.primary,
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.14,
    shadowRadius: 6,
    elevation: 2,
  },
  inputWrapFocused: {
    borderColor: Colors.primary,
    backgroundColor: '#FFFFFF',
  },
  inputIcon: {
    marginLeft: 8,
  },
  eyeBtn: {
    padding: 6,
    marginRight: 2,
  },
  input: {
    flex: 1,
    height: '100%',
    color: '#111B21',
    fontSize: 13.5,
  },
  submitButton: {
    backgroundColor: Colors.primary,
    borderRadius: 14,
    height: 52,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 8,
    shadowColor: Colors.primaryDark,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.25,
    shadowRadius: 6,
    elevation: 4,
  },
  submitButtonDim: {
    opacity: 0.55,
  },
  submitButtonDisabled: {
    opacity: 0.7,
  },
  submitText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '800',
  },
  supportRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 24,
    gap: 6,
  },
  supportText: {
    color: '#0E7C45',
    fontSize: 12.5,
    fontWeight: '700',
  },
  versionText: {
    color: '#B0BEC5',
    fontSize: 11,
    fontWeight: '600',
    textAlign: 'center',
    marginTop: 30,
  },
});

// «الوضع الداكن» — نفس ChatDark palette المستخدمة في الشات والرئيسية.
const baseDl = StyleSheet.create({
  container: { backgroundColor: ChatDark.bg },
  logoTile: { backgroundColor: ChatDark.surface },
  formContainer: { backgroundColor: ChatDark.bg },
  welcomeTitle: { color: ChatDark.text },
  welcomeSub: { color: ChatDark.textSub },
  errorBox: { backgroundColor: 'rgba(239,68,68,0.16)' },
  label: { color: ChatDark.textSub },
  inputWrap: { backgroundColor: ChatDark.insetBg, borderColor: ChatDark.hairline },
  inputWrapFocused: { backgroundColor: ChatDark.surface },
  input: { color: ChatDark.text },
});
