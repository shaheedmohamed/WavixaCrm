import React, { useRef } from 'react';
import { ScrollView, TouchableOpacity, Text, StyleSheet, View } from 'react-native';
import { MaterialCommunityIcons, Ionicons } from '@expo/vector-icons';
import { Colors, ChatDark } from '../constants/theme';
import { ChatList, FilterScope } from '../types/crm';
import { FAVORITES_LIST_NAME } from '../services/chatPrefs';
import { isRTL, t, useDirStyles } from '../services/i18n';

interface FilterBarProps {
  selectedScope: FilterScope;
  onSelectScope: (scope: FilterScope) => void;
  unreadCount?: number;
  favoritesCount?: number;
  chatLists?: ChatList[];
  isAgent?: boolean;
  hideGroups?: boolean;
  onPressCreateList?: () => void;
  onLongPressCustomList?: (list: ChatList) => void;
  // Long-press on a non-custom chip (e.g. "محادثاتي" opens the my-chats sheet).
  onLongPressScope?: (scope: FilterScope) => void;
  dark?: boolean;
}

export interface FilterItem {
  id: FilterScope;
  label: string;
  icon?: string;
  badge?: number;
  customList?: ChatList;
}

export interface BuildFilterItemsOptions {
  unreadCount?: number;
  favoritesCount?: number;
  chatLists?: ChatList[];
  isAgent?: boolean;
  hideGroups?: boolean;
}

// Single source of truth for the chip order — the list screen reuses it to
// resolve "next/previous tab" for horizontal swipe navigation.
export const buildFilterItems = ({
  unreadCount = 0,
  favoritesCount = 0,
  chatLists = [],
  isAgent = false,
  hideGroups = false,
}: BuildFilterItemsOptions): FilterItem[] => {
  const customLists = chatLists.filter((l) => l.name !== FAVORITES_LIST_NAME);
  const unreadChip: FilterItem = {
    id: 'unread',
    label: t('غير مقروءة'),
    badge: unreadCount > 0 ? unreadCount : undefined,
  };
  const favoritesChip: FilterItem = {
    id: 'favorites',
    label: t('المفضلة'),
    icon: 'heart-outline',
    badge: favoritesCount > 0 ? favoritesCount : undefined,
  };
  const groupsChips: FilterItem[] = hideGroups
    ? []
    : [{ id: 'groups' as FilterScope, label: t('المجموعات'), icon: 'account-group-outline' }];

  // Fixed lead order (owner request): «الشاتات / محادثاتي / غير مقروءة /
  // المكتملة» — resolved moved up from the tail so the done queue is one
  // swipe away. Remaining queues, sinks, and custom lists trail behind.
  const base: FilterItem[] = isAgent
    ? [
        { id: 'chats', label: t('الشاتات'), icon: 'chat-outline' },
        { id: 'mine', label: t('محادثاتي'), icon: 'account-outline' },
        unreadChip,
        { id: 'resolved' as FilterScope, label: t('المكتملة'), icon: 'check-circle-outline' },
        { id: 'unassigned', label: t('جديد / متاح'), icon: 'account-plus-outline' },
        { id: 'waiting', label: t('بانتظار رد'), icon: 'timer-sand' },
        { id: 'snoozed', label: t('مؤجلة'), icon: 'sleep' },
        favoritesChip,
        ...groupsChips,
      ]
    : [
        { id: 'chats', label: t('الشاتات'), icon: 'chat-outline' },
        { id: 'mine', label: t('محادثاتي'), icon: 'account-outline' },
        unreadChip,
        { id: 'resolved' as FilterScope, label: t('المكتملة'), icon: 'check-circle-outline' },
        { id: 'waiting', label: t('بانتظار رد'), icon: 'timer-sand' },
        { id: 'unassigned', label: t('جديد / متاح'), icon: 'account-plus-outline' },
        favoritesChip,
        ...groupsChips,
        { id: 'snoozed', label: t('مؤجلة'), icon: 'sleep' },
        { id: 'archived' as FilterScope, label: t('المؤرشفة'), icon: 'archive-outline' },
      ];

  return [
    ...base,
    ...customLists.map((l) => ({
      id: `list:${l.id}` as FilterScope,
      label: l.name,
      icon: 'format-list-bulleted',
      badge: l.conversation_ids?.length ? l.conversation_ids.length : undefined,
      customList: l,
    })),
  ];
};

export const FilterBar: React.FC<FilterBarProps> = React.memo(function FilterBar({
  selectedScope,
  onSelectScope,
  unreadCount = 0,
  favoritesCount = 0,
  chatLists = [],
  isAgent = false,
  hideGroups = false,
  onPressCreateList,
  onLongPressCustomList,
  onLongPressScope,
  dark = false,
}) {
  const dl = useDirStyles(baseDl);
  const styles = useDirStyles(baseStyles);
  const scrollRef = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const userScrolledRef = useRef(false);

  const baseFilters = buildFilterItems({
    unreadCount,
    favoritesCount,
    chatLists,
    isAgent,
    hideGroups,
  });

  return (
    <View style={[styles.wrapper, dark && dl.wrapper]}>
      <ScrollView
        ref={scrollRef}
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.scrollContent}
        onContentSizeChange={() => {
          // row-reverse pins the first chip (الشاتات) to the content's
          // right edge, but offset 0 shows the left edge (المؤرشفة). Keep
          // the visual start anchored until the user scrolls manually.
          // English (mirrored row) already anchors the start at offset 0 —
          // only the RTL row-reverse needs the end-anchor.
          if (!userScrolledRef.current && isRTL()) {
            requestAnimationFrame(() =>
              scrollRef.current?.scrollToEnd({ animated: false })
            );
          }
        }}
        onScrollBeginDrag={() => {
          userScrolledRef.current = true;
        }}
      >
        {baseFilters.map((item) => {
          const isActive = selectedScope === item.id;
          return (
            <TouchableOpacity
              key={item.id}
              style={[styles.chip, dark && dl.chip, isActive && styles.chipActive]}
              onPress={() => onSelectScope(item.id)}
              onLongPress={
                item.customList && onLongPressCustomList
                  ? () => onLongPressCustomList(item.customList!)
                  : onLongPressScope
                    ? () => onLongPressScope(item.id)
                    : undefined
              }
              delayLongPress={300}
              activeOpacity={0.75}
            >
              {item.icon && (
                item.customList?.color ? (
                  <View
                    style={[
                      styles.listColorDot,
                      { backgroundColor: item.customList.color },
                    ]}
                  />
                ) : (
                  <MaterialCommunityIcons
                    name={item.icon as any}
                    size={14}
                    color={isActive ? '#FFFFFF' : dark ? ChatDark.meta : '#667781'}
                  />
                )
              )}

              <Text style={[styles.chipText, dark && dl.chipText, isActive && styles.chipTextActive]}>
                {item.label}
              </Text>

              {item.badge !== undefined && item.badge > 0 && (
                <View style={[styles.badge, isActive && styles.badgeActive]}>
                  <Text style={[styles.badgeText, isActive && styles.badgeTextActive]}>
                    {item.badge}
                  </Text>
                </View>
              )}
            </TouchableOpacity>
          );
        })}

        {onPressCreateList && (
          <TouchableOpacity
            style={[styles.addListChip, dark && dl.addListChip]}
            onPress={onPressCreateList}
            activeOpacity={0.75}
          >
            <Ionicons name="add" size={16} color={dark ? '#00A884' : Colors.primaryDark} />
            <Text style={[styles.addListText, dark && dl.addListText]}>{t('قائمة')}</Text>
          </TouchableOpacity>
        )}
      </ScrollView>
    </View>
  );
});

const baseStyles = StyleSheet.create({
  listColorDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
  },
  wrapper: {
    backgroundColor: '#FFFFFF',
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#E9EDEF',
    paddingVertical: 7,
  },
  scrollContent: {
    flexDirection: 'row-reverse',
    paddingHorizontal: 12,
    alignItems: 'center',
    gap: 6,
  },
  chip: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    paddingHorizontal: 11,
    height: 32,
    borderRadius: 16,
    backgroundColor: '#F0F2F5',
    gap: 5,
  },
  chipActive: {
    backgroundColor: Colors.primary,
    shadowColor: Colors.primaryDark,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.3,
    shadowRadius: 4,
    elevation: 3,
  },
  chipText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#54656F',
  },
  chipTextActive: {
    color: '#FFFFFF',
    fontWeight: '700',
  },
  badge: {
    backgroundColor: '#00A884',
    borderRadius: 9,
    paddingHorizontal: 5,
    height: 17,
    minWidth: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeActive: {
    backgroundColor: '#FFFFFF',
  },
  badgeText: {
    color: '#FFFFFF',
    fontSize: 10,
    fontWeight: '800',
  },
  badgeTextActive: {
    color: Colors.primaryDark,
  },
  addListChip: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    paddingHorizontal: 10,
    height: 31,
    borderRadius: 16,
    backgroundColor: '#E8F8F5',
    borderWidth: 1,
    borderColor: '#B6E3D4',
    gap: 3,
  },
  addListText: {
    fontSize: 11.5,
    fontWeight: '700',
    color: Colors.primaryDark,
  },
});

// «الوضع الداكن» — the row rides on the ChatDark canvas; inactive chips lift
// to surface, the selected chip keeps the brand green so the active state
// reads exactly like the light theme.
const baseDl = StyleSheet.create({
  wrapper: { backgroundColor: ChatDark.bg, borderBottomColor: ChatDark.hairline },
  chip: { backgroundColor: ChatDark.surface },
  chipText: { color: ChatDark.textSub },
  addListChip: {
    backgroundColor: 'rgba(0,168,132,0.14)',
    borderColor: 'rgba(0,168,132,0.35)',
  },
  addListText: { color: '#00A884' },
});
