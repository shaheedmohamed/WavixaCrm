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

  return (
    <View style={[styles.navBar, dark && dl.navBar, { paddingBottom: bottomInset, height: 58 + insets.bottom }]}>
      {/* 1. Chats (Rightmost in RTL) */}
      <TouchableOpacity
        style={styles.tabItem}
        onPress={() => onTabPress('chats')}
        onLongPress={() => onTabLongPress?.('chats')}
        delayLongPress={350}
        activeOpacity={0.7}
      >
        <View style={styles.iconWrap}>
          <MaterialCommunityIcons
            name={activeTab === 'chats' ? 'chat' : 'chat-outline'}
            size={22}
            color={activeTab === 'chats' ? Colors.primary : inactiveColor}
          />
          {totalUnread > 0 && (
            <View style={styles.tabBadge}>
              <Text style={styles.tabBadgeText}>
                {totalUnread > 99 ? '99+' : totalUnread}
              </Text>
            </View>
          )}
        </View>
        <Text
          style={[
            styles.tabLabel,
            dark && dl.tabLabel,
            activeTab === 'chats' && styles.tabLabelActive,
          ]}
        >
          {t('المحادثات')}
        </Text>
        {activeTab === 'chats' && <View style={styles.activeIndicator} />}
      </TouchableOpacity>

      {/* 2. Starred messages */}
      <TouchableOpacity
        style={styles.tabItem}
        onPress={() => onTabPress('starred')}
        onLongPress={() => onTabLongPress?.('starred')}
        delayLongPress={350}
        activeOpacity={0.7}
      >
        <Ionicons
          name={activeTab === 'starred' ? 'star' : 'star-outline'}
          size={21}
          color={activeTab === 'starred' ? Colors.primary : inactiveColor}
        />
        <Text
          style={[
            styles.tabLabel,
            dark && dl.tabLabel,
            activeTab === 'starred' && styles.tabLabelActive,
          ]}
        >
          {t('المميزة')}
        </Text>
        {activeTab === 'starred' && <View style={styles.activeIndicator} />}
      </TouchableOpacity>

      {/* 3. Center Floating Action Button (New Chat) */}
      <View style={styles.fabContainer}>
        <TouchableOpacity
          style={[styles.fab, dark && dl.fab]}
          onPress={onNewChatPress}
          activeOpacity={0.85}
        >
          <MaterialCommunityIcons name="chat-plus" size={24} color="#FFFFFF" />
        </TouchableOpacity>
      </View>

      {/* 4. Statuses (WhatsApp stories) — demo account only for now. Took
          the shortcuts tab's slot after الاختصارات moved into settings. */}
      {showStatuses && (
      <TouchableOpacity
        style={styles.tabItem}
        onPress={() => onTabPress('statuses')}
        onLongPress={() => onTabLongPress?.('statuses')}
        delayLongPress={350}
        activeOpacity={0.7}
      >
        <View style={styles.iconWrap}>
          <MaterialCommunityIcons
            name="circle-double"
            size={21}
            color={activeTab === 'statuses' ? Colors.primary : inactiveColor}
          />
          {showStatusDot && <View style={styles.statusDot} />}
        </View>
        <Text
          style={[
            styles.tabLabel,
            dark && dl.tabLabel,
            activeTab === 'statuses' && styles.tabLabelActive,
          ]}
        >
          {t('الحالة')}
        </Text>
        {activeTab === 'statuses' && <View style={styles.activeIndicator} />}
      </TouchableOpacity>
      )}

      {/* 5. Calls — سجل المكالمات */}
      <TouchableOpacity
        style={styles.tabItem}
        onPress={() => onTabPress('calls')}
        onLongPress={() => onTabLongPress?.('calls')}
        delayLongPress={350}
        activeOpacity={0.7}
      >
        <Ionicons
          name={activeTab === 'calls' ? 'call' : 'call-outline'}
          size={21}
          color={activeTab === 'calls' ? Colors.primary : inactiveColor}
        />
        <Text
          style={[
            styles.tabLabel,
            dark && dl.tabLabel,
            activeTab === 'calls' && styles.tabLabelActive,
          ]}
        >
          {t('المكالمات')}
        </Text>
        {activeTab === 'calls' && <View style={styles.activeIndicator} />}
      </TouchableOpacity>

      {/* 6. Settings */}
      <TouchableOpacity
        style={styles.tabItem}
        onPress={() => onTabPress('settings')}
        onLongPress={() => onTabLongPress?.('settings')}
        delayLongPress={350}
        activeOpacity={0.7}
      >
        <Ionicons
          name={activeTab === 'settings' ? 'settings-sharp' : 'settings-outline'}
          size={21}
          color={activeTab === 'settings' ? Colors.primary : inactiveColor}
        />
        <Text
          style={[
            styles.tabLabel,
            dark && dl.tabLabel,
            activeTab === 'settings' && styles.tabLabelActive,
          ]}
        >
          {t('الإعدادات')}
        </Text>
        {activeTab === 'settings' && <View style={styles.activeIndicator} />}
      </TouchableOpacity>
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
  activeIndicator: {
    position: 'absolute',
    bottom: -5,
    width: 24,
    height: 2.5,
    backgroundColor: Colors.primary,
    borderRadius: 2,
  },
  fabContainer: {
    alignItems: 'center',
    justifyContent: 'center',
    top: -14,
    marginHorizontal: 4,
  },
  fab: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: Colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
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
  fab: { borderColor: ChatDark.surface },
});
