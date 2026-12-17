import React from 'react';
import { View, StyleSheet, TouchableOpacity, Text } from 'react-native';
import { Image } from 'expo-image';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { CareBotLogo } from './CareBotLogo';
import { useAuth } from '../context/AuthContext';
import { Colors } from '../constants/theme';
import { useDirStyles } from '../services/i18n';

interface HeaderProps {
  onOpenMenu: () => void;
  onOpenProfile?: () => void;
  // Tap on the workload pill (x/max chats) — opens the "my chats" bubble.
  onOpenMyChats?: () => void;
  // Live active-chats count (scope=mine total) — beats the cached user object.
  activeChatsOverride?: number | null;
}

export const Header: React.FC<HeaderProps> = ({ onOpenMenu, onOpenProfile, onOpenMyChats, activeChatsOverride }) => {
  const styles = useDirStyles(baseStyles);
  const { user, isAgent } = useAuth();
  const insets = useSafeAreaInsets();

  // First letter of the account email (per user request) — falls back to
  // the display name, then 'C', so the bubble never renders empty.
  const userInitial = (
    user?.email?.trim().charAt(0) ||
    user?.name?.trim().charAt(0) ||
    'C'
  ).toUpperCase();
  const topPad = Math.max(insets.top + 8, 16);

  return (
    <LinearGradient
      colors={[Colors.primaryMuted, Colors.headerBg, Colors.headerBgDark]}
      start={{ x: 0.15, y: 0 }}
      end={{ x: 0.9, y: 1 }}
      style={[styles.header, { paddingTop: topPad }]}
    >
      <View style={styles.row}>
        {/* Right side (RTL): user avatar with online dot */}
        <View style={styles.rightSlot}>
          <TouchableOpacity
            activeOpacity={0.8}
            onPress={onOpenProfile || onOpenMenu}
            style={styles.avatarWrap}
          >
            {user?.avatar ? (
              <Image source={{ uri: user.avatar }} style={styles.avatarImage} />
            ) : (
              <View style={styles.avatarPlaceholder}>
                <Text style={styles.avatarLetter}>{userInitial}</Text>
              </View>
            )}
            <View style={styles.onlineDot} />
          </TouchableOpacity>
        </View>

        {/* True optical center: CareBot icon + title */}
        <View style={styles.logoContainer}>
          <CareBotLogo size="medium" />
        </View>

        {/* Left side: three-dot menu at the edge, workload pill inner */}
        <View style={styles.leftSlot}>
          <TouchableOpacity
            activeOpacity={0.7}
            onPress={onOpenMenu}            style={styles.iconButton}
            hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
          >
            <MaterialCommunityIcons name="dots-vertical" size={23} color="#FFFFFF" />
          </TouchableOpacity>

          {isAgent && user?.max_active_chats ? (
            <TouchableOpacity
              style={styles.workloadBadge}
              onPress={onOpenMyChats}
              disabled={!onOpenMyChats}
              activeOpacity={0.7}
              hitSlop={{ top: 8, bottom: 8, left: 6, right: 6 }}
            >
              <MaterialCommunityIcons
                name="briefcase-account-outline"
                size={13}
                color="#FFFFFF"
              />
              <Text style={styles.workloadText}>
                {activeChatsOverride ?? user.active_chats ?? 0}/{user.max_active_chats}
              </Text>
            </TouchableOpacity>
          ) : null}
        </View>
      </View>
    </LinearGradient>
  );
};

const baseStyles = StyleSheet.create({
  header: {
    backgroundColor: Colors.headerBg,
    paddingHorizontal: 16,
    paddingBottom: 13,
    borderBottomLeftRadius: 20,
    borderBottomRightRadius: 20,
    elevation: 4,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.16,
    shadowRadius: 5,
  },
  row: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 44,
  },
  rightSlot: {
    minWidth: 72,
    flexDirection: 'row-reverse',
    alignItems: 'center',
    justifyContent: 'flex-start',
  },
  leftSlot: {
    minWidth: 72,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-start',
    gap: 6,
  },
  avatarWrap: {
    position: 'relative',
  },
  avatarImage: {
    width: 40,
    height: 40,
    borderRadius: 20,
    borderWidth: 1.5,
    borderColor: 'rgba(255, 255, 255, 0.9)',
  },
  avatarPlaceholder: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: '#008069',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1.5,
    borderColor: 'rgba(255, 255, 255, 0.9)',
  },
  avatarLetter: {
    color: '#FFFFFF',
    fontWeight: '800',
    fontSize: 16,
  },
  onlineDot: {
    position: 'absolute',
    bottom: -1,
    left: -1,
    width: 11,
    height: 11,
    borderRadius: 6,
    backgroundColor: '#25D366',
    borderWidth: 2,
    borderColor: Colors.headerBg,
  },
  logoContainer: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  workloadBadge: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 5,
    backgroundColor: 'rgba(255, 255, 255, 0.18)',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 11,
  },
  workloadText: {
    color: '#FFFFFF',
    fontSize: 11.5,
    fontWeight: '800',
  },
  iconButton: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: 'rgba(255, 255, 255, 0.08)',
    alignItems: 'center',
    justifyContent: 'center',
  },
});
