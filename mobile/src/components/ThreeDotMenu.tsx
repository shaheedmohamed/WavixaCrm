import React from 'react';
import {
  Modal,
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  TouchableWithoutFeedback,
} from 'react-native';
import { MaterialCommunityIcons, Ionicons, Feather } from '@expo/vector-icons';
import { useAuth } from '../context/AuthContext';
import { Colors, ChatDark } from '../constants/theme';
import { useDarkMode } from '../hooks/useDarkMode';
import { t, useDirStyles } from '../services/i18n';

interface ThreeDotMenuProps {
  visible: boolean;
  onClose: () => void;
  onOpenDevices?: () => void;
  onOpenQuickReplies?: () => void;
  onOpenArchived?: () => void;
  onOpenProfile?: () => void;
  onOpenNewChat?: () => void;
  onOpenCalls?: () => void;
  onOpenStarred?: () => void;
  onOpenScheduled?: () => void;
  onOpenMediaLibrary?: () => void;
  onOpenSellerBot?: () => void;
  onOpenWaRegister?: () => void;
  onOpenStats?: () => void;
  onOpenManager?: () => void;
  onOpenWaitingRoom?: () => void;
  onOpenSupport?: () => void;
}

export const ThreeDotMenu: React.FC<ThreeDotMenuProps> = ({
  visible,
  onClose,
  onOpenDevices,
  onOpenQuickReplies,
  onOpenArchived,
  onOpenProfile,
  onOpenNewChat,
  onOpenCalls,
  onOpenStarred,
  onOpenScheduled,
  onOpenMediaLibrary,
  onOpenSellerBot,
  onOpenWaRegister,
  onOpenStats,
  onOpenManager,
  onOpenWaitingRoom,
  onOpenSupport,
}) => {
  const dl = useDirStyles(baseDl);
  const styles = useDirStyles(baseStyles);
  const { user, logout, isAgent } = useAuth();
  const dark = useDarkMode();
  const itemIcon = dark ? ChatDark.text : '#111B21';

  const handleAction = (callback?: () => void) => {
    onClose();
    if (callback) {
      setTimeout(callback, 100);
    }
  };

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
    >
      <TouchableWithoutFeedback onPress={onClose}>
        <View style={styles.overlay}>
          <TouchableWithoutFeedback>
            <View style={[styles.menuContainer, dark && dl.menuContainer]}>
              {/* User Header */}
              <View style={[styles.userSection, dark && dl.userSection]}>
                <Text style={[styles.userName, dark && dl.userName]} numberOfLines={1}>
                  {user?.name || t('موظف خدمة العملاء')}
                </Text>
                <Text style={[styles.userRole, dark && dl.userRole]}>
                  {isAgent ? t('موظف خدمة عملاء') : t('مدير النظام')}
                  {user?.group_name ? ` • ${user.group_name}` : ''}
                </Text>
                {isAgent && user?.max_active_chats ? (
                  <Text style={styles.workloadText}>
                    {t('العبء:')} {user.active_chats || 0} {t('من أصل')} {user.max_active_chats} {t('محادثة')}
                  </Text>
                ) : null}
              </View>

              <View style={[styles.divider, dark && dl.divider]} />

              {/* Menu items */}
              {onOpenNewChat && (
                <TouchableOpacity
                  style={styles.menuItem}
                  onPress={() => handleAction(onOpenNewChat)}
                >
                  <MaterialCommunityIcons name="chat-plus-outline" size={20} color={itemIcon} />
                  <Text style={[styles.menuItemText, dark && dl.menuItemText]}>{t('محادثة جديدة')}</Text>
                </TouchableOpacity>
              )}

              {onOpenCalls && (
                <TouchableOpacity
                  style={styles.menuItem}
                  onPress={() => handleAction(onOpenCalls)}
                >
                  <Ionicons name="call-outline" size={20} color={itemIcon} />
                  <Text style={[styles.menuItemText, dark && dl.menuItemText]}>{t('المكالمات')}</Text>
                </TouchableOpacity>
              )}

              {onOpenManager && !isAgent && (
                <TouchableOpacity
                  style={styles.menuItem}
                  onPress={() => handleAction(onOpenManager)}
                >
                  <MaterialCommunityIcons name="briefcase-outline" size={20} color="#B45309" />
                  <Text style={[styles.menuItemText, { color: dark ? '#E5A04C' : '#B45309', fontWeight: '700' }]}>{t('لوحة المدير')}</Text>
                </TouchableOpacity>
              )}

              {onOpenWaitingRoom && !isAgent && (
                <TouchableOpacity
                  style={styles.menuItem}
                  onPress={() => handleAction(onOpenWaitingRoom)}
                >
                  <Ionicons name="hourglass-outline" size={20} color={dark ? '#F87171' : '#B91C1C'} />
                  <Text style={[styles.menuItemText, dark && dl.menuItemText]}>{t('المحادثات المستنية')}</Text>
                </TouchableOpacity>
              )}

              {onOpenDevices && (
                <TouchableOpacity
                  style={styles.menuItem}
                  onPress={() => handleAction(onOpenDevices)}
                >
                  <MaterialCommunityIcons name="cellphone-link" size={20} color={itemIcon} />
                  <Text style={[styles.menuItemText, dark && dl.menuItemText]}>{t('أجهزة الواتساب المتصلة')}</Text>
                </TouchableOpacity>
              )}

              {onOpenQuickReplies && (
                <TouchableOpacity
                  style={styles.menuItem}
                  onPress={() => handleAction(onOpenQuickReplies)}
                >
                  <MaterialCommunityIcons name="flash-outline" size={20} color={itemIcon} />
                  <Text style={[styles.menuItemText, dark && dl.menuItemText]}>{t('الردود السريعة')}</Text>
                </TouchableOpacity>
              )}

              {onOpenStarred && (
                <TouchableOpacity
                  style={styles.menuItem}
                  onPress={() => handleAction(onOpenStarred)}
                >
                  <Ionicons name="star-outline" size={20} color={itemIcon} />
                  <Text style={[styles.menuItemText, dark && dl.menuItemText]}>{t('الرسائل المميزة')}</Text>
                </TouchableOpacity>
              )}

              {onOpenScheduled && (
                <TouchableOpacity
                  style={styles.menuItem}
                  onPress={() => handleAction(onOpenScheduled)}
                >
                  <Ionicons name="alarm-outline" size={20} color={itemIcon} />
                  <Text style={[styles.menuItemText, dark && dl.menuItemText]}>{t('الرسائل المجدولة')}</Text>
                </TouchableOpacity>
              )}

              {onOpenSellerBot && !isAgent && (
                <TouchableOpacity
                  style={styles.menuItem}
                  onPress={() => handleAction(onOpenSellerBot)}
                >
                  <MaterialCommunityIcons name="robot-happy-outline" size={20} color="#00A884" />
                  <Text style={[styles.menuItemText, { color: dark ? '#00A884' : '#008069', fontWeight: '700' }]}>{t('البياع')}</Text>
                </TouchableOpacity>
              )}

              {onOpenMediaLibrary && (
                <TouchableOpacity
                  style={styles.menuItem}
                  onPress={() => handleAction(onOpenMediaLibrary)}
                >
                  <MaterialCommunityIcons name="image-multiple-outline" size={20} color={itemIcon} />
                  <Text style={[styles.menuItemText, dark && dl.menuItemText]}>{t('مكتبة الوسائط')}</Text>
                </TouchableOpacity>
              )}

              {onOpenWaRegister && (
                <TouchableOpacity
                  style={styles.menuItem}
                  onPress={() => handleAction(onOpenWaRegister)}
                >
                  <MaterialCommunityIcons name="cellphone-check" size={20} color={itemIcon} />
                  <Text style={[styles.menuItemText, dark && dl.menuItemText]}>{t('تسجيل رقم واتساب')}</Text>
                </TouchableOpacity>
              )}

              {onOpenStats && (
                <TouchableOpacity
                  style={styles.menuItem}
                  onPress={() => handleAction(onOpenStats)}
                >
                  <Ionicons name="bar-chart-outline" size={20} color={itemIcon} />
                  <Text style={[styles.menuItemText, dark && dl.menuItemText]}>{t('الإحصائيات')}</Text>
                </TouchableOpacity>
              )}

              {onOpenArchived && (
                <TouchableOpacity
                  style={styles.menuItem}
                  onPress={() => handleAction(onOpenArchived)}
                >
                  <Feather name="archive" size={19} color={itemIcon} />
                  <Text style={[styles.menuItemText, dark && dl.menuItemText]}>{t('المحادثات المؤرشفة')}</Text>
                </TouchableOpacity>
              )}

              {onOpenProfile && (
                <TouchableOpacity
                  style={styles.menuItem}
                  onPress={() => handleAction(onOpenProfile)}
                >
                  <Ionicons name="person-outline" size={20} color={itemIcon} />
                  <Text style={[styles.menuItemText, dark && dl.menuItemText]}>{t('الملف الشخصي')}</Text>
                </TouchableOpacity>
              )}

              {onOpenSupport && (
                <TouchableOpacity
                  style={styles.menuItem}
                  onPress={() => handleAction(onOpenSupport)}
                >
                  <Ionicons name="headset-outline" size={20} color="#25D366" />
                  <Text style={[styles.menuItemText, dark && dl.menuItemText]}>{t('دعم التطبيق')}</Text>
                </TouchableOpacity>
              )}

              <View style={[styles.divider, dark && dl.divider]} />

              {/* Logout */}
              <TouchableOpacity
                style={[styles.menuItem, styles.logoutItem]}
                onPress={() => handleAction(logout)}
              >
                <MaterialCommunityIcons name="logout" size={20} color="#EF4444" />
                <Text style={styles.logoutText}>{t('تسجيل الخروج')}</Text>
              </TouchableOpacity>
            </View>
          </TouchableWithoutFeedback>
        </View>
      </TouchableWithoutFeedback>
    </Modal>
  );
};

const baseStyles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.3)',
    justifyContent: 'flex-start',
    alignItems: 'flex-start',
  },
  menuContainer: {
    width: 240,
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    marginTop: 50,
    marginLeft: 14,
    paddingVertical: 8,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.25,
    shadowRadius: 10,
    elevation: 8,
    borderWidth: 1,
    borderColor: '#E9EDEF',
  },
  userSection: {
    paddingHorizontal: 16,
    paddingVertical: 10,
    backgroundColor: '#F8FAFB',
    borderTopLeftRadius: 14,
    borderTopRightRadius: 14,
    alignItems: 'flex-end',
  },
  userName: {
    fontSize: 14,
    fontWeight: '800',
    color: '#111B21',
  },
  userRole: {
    fontSize: 11,
    color: '#667781',
    marginTop: 2,
  },
  workloadText: {
    fontSize: 10.5,
    color: Colors.primary,
    fontWeight: '700',
    marginTop: 3,
  },
  divider: {
    height: 1,
    backgroundColor: '#F0F2F5',
    marginVertical: 4,
  },
  menuItem: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    paddingVertical: 11,
    paddingHorizontal: 16,
    gap: 12,
  },
  menuItemText: {
    fontSize: 13,
    color: '#111B21',
    fontWeight: '500',
    flex: 1,
    textAlign: 'right',
  },
  logoutItem: {
    marginTop: 2,
  },
  logoutText: {
    fontSize: 13,
    color: '#EF4444',
    fontWeight: '700',
    flex: 1,
    textAlign: 'right',
  },
});


// «الوضع الداكن» — the dropdown lifts to ChatDark.surface; borders/dividers
// take the hairline so the menu reads as one continuous dark panel.
const baseDl = StyleSheet.create({
  menuContainer: { backgroundColor: ChatDark.surface, borderColor: ChatDark.hairline },
  userSection: { backgroundColor: ChatDark.surfaceAlt },
  userName: { color: ChatDark.text },
  userRole: { color: ChatDark.textSub },
  divider: { backgroundColor: ChatDark.hairline },
  menuItemText: { color: ChatDark.text },
});
