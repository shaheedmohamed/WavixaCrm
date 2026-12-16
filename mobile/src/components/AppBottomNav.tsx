import React from 'react';
import { BottomNav, BottomTabType } from './BottomNav';
import { useDarkMode } from '../hooks/useDarkMode';

export type NavTarget = BottomTabType | 'new-chat';

interface AppBottomNavProps {
  /** Which tab owns this screen — 'none' when it isn't one of the four. */
  activeTab: BottomTabType | 'none';
  /** index.tsx owns the overlay router — tabs switch overlays, 'new-chat'
   *  closes the overlay then opens the new-chat sheet on the list. */
  onNavTab?: (target: NavTarget) => void;
  onTabLongPress?: (tab: BottomTabType) => void;
}

// BottomNav wrapper every non-chat, non-manager screen mounts so the nav
// rail is app-wide — wires dark mode internally so host screens pass just
// one callback.
export const AppBottomNav: React.FC<AppBottomNavProps> = ({
  activeTab,
  onNavTab,
  onTabLongPress,
}) => {
  const dark = useDarkMode();
  return (
    <BottomNav
      activeTab={activeTab}
      onTabPress={(t) => onNavTab?.(t)}
      onTabLongPress={onTabLongPress}
      onNewChatPress={() => onNavTab?.('new-chat')}
      showStatuses
      dark={dark}
    />
  );
};
