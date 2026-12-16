import React from 'react';
import { BottomNav, BottomTabType } from './BottomNav';
import { useDarkMode } from '../hooks/useDarkMode';
import { useAuth } from '../context/AuthContext';
import { guidePrefs, useGuideHintVisible } from '../services/guidePrefs';

export type NavTarget = BottomTabType | 'new-chat';

interface AppBottomNavProps {
  /** Which tab owns this screen — 'none' when it isn't one of the five. */
  activeTab: BottomTabType | 'none';
  /** index.tsx owns the overlay router — tabs switch overlays, 'new-chat'
   *  closes the overlay then opens the new-chat sheet on the list. */
  onNavTab?: (target: NavTarget) => void;
  onTabLongPress?: (tab: BottomTabType) => void;
}

// BottomNav wrapper every non-chat, non-manager screen mounts so the nav
// rail is app-wide: wires dark mode, the demo-account statuses gate and
// the guide-seen hint internally, so host screens pass just one callback.
export const AppBottomNav: React.FC<AppBottomNavProps> = ({
  activeTab,
  onNavTab,
  onTabLongPress,
}) => {
  const dark = useDarkMode();
  const { user } = useAuth();
  const guideHintVisible = useGuideHintVisible();
  React.useEffect(() => guidePrefs.init(), []);
  const showStatuses =
    (user?.email ?? '').trim().toLowerCase() === 'demo@crm.com';
  return (
    <BottomNav
      activeTab={activeTab}
      onTabPress={(t) => {
        if (t === 'shortcuts') guidePrefs.markSeen();
        if (t === 'statuses' && !showStatuses) return;
        onNavTab?.(t);
      }}
      onTabLongPress={onTabLongPress}
      onNewChatPress={() => onNavTab?.('new-chat')}
      showStatuses={showStatuses}
      guideHintVisible={guideHintVisible}
      dark={dark}
    />
  );
};
