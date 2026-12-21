import React, { useEffect, useSyncExternalStore } from 'react';
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native';
import { MaterialCommunityIcons, Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Colors, ChatDark } from '../constants/theme';
import { t, useDirStyles } from '../services/i18n';
import { statusRings, statusCache } from '../services/statusCache';

export type BottomTabType = 'chats' | 'statuses' | 'starred' | 'calls' | 'settings';

interface BottomNavProps {
  /** 'none' — the bar sits on a screen that isn't one of the five tabs
   *  (media library, scheduled, stats…): nothing stays lit. */
  activeTab: BottomTabType | 'none';
  onTabPress: (tab: BottomTabType) => void;
  // Long-press shortcuts — chats jumps to the first unread conversation,
  // starred opens the starred screen.
  onTabLongPress?: (tab: BottomTabType) => void;
  onNewChatPress: () => void;
  totalUnread?: number;
  showStatuses?: boolean;
  dark?: boolean;
}

export const BottomNav: React.FC<BottomNavProps> = ({
  activeTab,
  onTabPress,
  onTabLongPress,
  onNewChatPress,
  totalUnread = 0,
  showStatuses = false,
  dark = false,
}) => {
  const dl = useDirStyles(baseDl);
  const styles = useDirStyles(baseStyles);
  const insets = useSafeAreaInsets();
  const bottomInset = Math.max(insets.bottom, 6);
  const inactiveColor = dark ? ChatDark.meta : '#8696A0';

  // الحالة tab dot — seeds from the sqlite snapshot instantly, then the
  // store updates live as statuses refresh anywhere in the app.
  const ringsSnap = useSyncExternalStore(statusRings.subscribe, statusRings.get);
  useEffect(() => {
    void statusCache.load();
  }, []);
  const showStatusDot = ringsSnap.hasUnseen && activeTab !== 'statuses';

  // The green raised circle is the ACTIVE tab's crown — it travels with
  // wherever the user is instead of sitting permanently on «new chat».
  const renderTab = (
    tab: BottomTabType,
    label: string,
    icon: React.ReactNode,
    activeIcon: React.ReactNode,
    badge?: React.ReactNode
  ) => {
    const active = activeTab === tab;
    return (
      <TouchableOpacity
        key={tab}
        style={styles.tabItem}
        onPress={() => onTabPress(tab)}
        onLongPress={() => onTabLongPress?.(tab)}
        delayLongPress={350}
        activeOpacity={0.7}
      >
        <View style={styles.iconSlot}>
          {active ? (
            <View style={[styles.activeCircle, dark && dl.activeCircle]}>
              {activeIcon}
              {badge}
            </View>
          ) : (
            <View style={styles.iconWrap}>
              {icon}
              {badge}
            </View>
          )}
        </View>
        <Text
          style={[
            styles.tabLabel,
            dark && dl.tabLabel,
            active && styles.tabLabelActive,
          ]}
        >
          {label}
        </Text>
      </TouchableOpacity>
    );
  };

  return (
    <View style={[styles.navBar, dark && dl.navBar, { paddingBottom: bottomInset, height: 58 + insets.bottom }]}>
      {/* 1. New chat — a plain action tab at the edge; the active-traveling
          crown owns the green style, not a permanent fixture. */}
      <TouchableOpacity
        style={styles.tabItem}
        onPress={onNewChatPress}
        activeOpacity={0.7}
      >
        <View style={styles.iconSlot}>
          <View style={styles.iconWrap}>
            <MaterialCommunityIcons name="chat-plus-outline" size={22} color={inactiveColor} />
          </View>
        </View>
        <Text style={[styles.tabLabel, dark && dl.tabLabel]}>
          {t('شات جديد')}
        </Text>
      </TouchableOpacity>

      {/* 2. Starred messages */}
      {renderTab(
        'starred',
        t('المميزة'),
        <Ionicons name="star-outline" size={21} color={inactiveColor} />,
        <Ionicons name="star" size={20} color="#FFFFFF" />
      )}

      {/* 3. Chats — home owns the center throne; the crown lands here most of the time */}
      {renderTab(
        'chats',
        t('المحادثات'),
        <MaterialCommunityIcons name="chat-outline" size={22} color={inactiveColor} />,
        <MaterialCommunityIcons name="chat" size={22} color="#FFFFFF" />,
        totalUnread > 0 ? (
          <View style={styles.tabBadge}>
            <Text style={styles.tabBadgeText}>
              {totalUnread > 99 ? '99+' : totalUnread}
            </Text>
          </View>
        ) : undefined
      )}

      {/* 4. Statuses (WhatsApp stories) — demo account only for now. Took
          the shortcuts tab's slot after الاختصارات moved into settings. */}
      {showStatuses &&
        renderTab(
          'statuses',
          t('الحالة'),
          <MaterialCommunityIcons name="circle-double" size={21} color={inactiveColor} />,
          <MaterialCommunityIcons name="circle-double" size={20} color="#FFFFFF" />,
          showStatusDot ? <View style={styles.statusDot} /> : undefined
        )}

      {/* 5. Settings */}
      {renderTab(
        'settings',
        t('الإعدادات'),
        <Ionicons name="settings-outline" size={21} color={inactiveColor} />,
        <Ionicons name="settings-sharp" size={20} color="#FFFFFF" />
      )}
    </View>
  );
};

const baseStyles = StyleSheet.create({
  navBar: {
    flexDirection: 'row-reverse', // RTL
    alignItems: 'center',
    justifyContent: 'space-around',
    backgroundColor: '#FFFFFF',
    borderTopWidth: 1,
    borderTopColor: '#F0F2F5',
    paddingVertical: 5,
    paddingHorizontal: 8,
    position: 'relative',
    height: 58,
  },
  tabItem: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 4,
  },
  iconWrap: {
    position: 'relative',
  },
  tabBadge: {
    position: 'absolute',
    top: -4,
    right: -8,
    backgroundColor: '#25D366',
    borderRadius: 8,
    minWidth: 16,
    height: 16,
    paddingHorizontal: 3,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tabBadgeText: {
    color: '#FFFFFF',
    fontSize: 9,
    fontWeight: '800',
  },
  // WhatsApp's plain green dot on the Updates tab — unseen stories exist.
  statusDot: {
    position: 'absolute',
    top: -2,
    right: -4,
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: '#25D366',
  },
  tabLabel: {
    fontSize: 10.5,
    color: '#8696A0',
    marginTop: 2,
    fontWeight: '500',
  },
  tabLabelActive: {
    color: Colors.primary,
    fontWeight: '700',
  },
  // Fixed-height icon slot — the active crown overflows upward without
  // shifting the label row, so switching tabs never makes the bar jump.
  iconSlot: {
    height: 26,
    alignItems: 'center',
    justifyContent: 'center',
  },
  // The traveling crown — the old fab's exact green-raised language, scaled
  // to tab size: filled brand circle, white glyph, lifted above the bar
  // with the same soft shadow. Wherever the user IS owns the emphasis now.
  activeCircle: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: Colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: -22,
    shadowColor: Colors.primaryDark,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.35,
    shadowRadius: 6,
    elevation: 6,
    borderWidth: 2,
    borderColor: '#FFFFFF',
  },
});

// «الوضع الداكن» — the bar lifts to ChatDark.surface (same strip the chat
// composer uses); the fab keeps the brand green, its ring now matches the
// bar so the cutout illusion survives on dark.
const baseDl = StyleSheet.create({
  navBar: { backgroundColor: ChatDark.surface, borderTopColor: ChatDark.hairline },
  tabLabel: { color: ChatDark.meta },
  activeCircle: { borderColor: ChatDark.surface },
});
