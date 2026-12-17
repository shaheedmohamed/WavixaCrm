import React, { useState } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { Image } from 'expo-image';
import { FontAwesome, MaterialCommunityIcons } from '@expo/vector-icons';
import { useAuth } from '../context/AuthContext';
import { avatarSrc } from '../services/media';
import { Conversation } from '../types/crm';
import { ChatDark } from '../constants/theme';
import { useDirStyles } from '../services/i18n';

interface ChatAvatarProps {
  conversation: Pick<Conversation, 'id' | 'contact_jid' | 'contact_avatar' | 'custom_avatar'>;
  title: string;
  size?: number;
  badge?: boolean;
  dark?: boolean;
}

/** Conversation profile picture — resolves through the backend avatar
 *  endpoint (token-authed, serves the cached local copy so expired CDN
 *  links never flicker) and falls back to the letter/group placeholder. */
const ChatAvatarComponent: React.FC<ChatAvatarProps> = ({
  conversation,
  title,
  size = 48,
  badge = false,
  dark = false,
}) => {
  const styles = useDirStyles(baseStyles);
  const { token } = useAuth();
  // Track which uri failed rather than a boolean — when the backend heals the
  // avatar the versioned url changes and the placeholder auto-retries.
  const [failedUri, setFailedUri] = useState<string | null>(null);
  const uri = avatarSrc(conversation, token);
  const failed = uri !== null && uri === failedUri;

  const isGroup = conversation.contact_jid?.includes('@g.us');
  const initial = (title || ' ').trim().charAt(0).toUpperCase();
  const radius = size / 2;
  const badgeSize = Math.max(13, Math.round(size * 0.31));

  return (
    <View style={styles.wrap}>
      {uri && !failed ? (
        <Image
          source={{ uri }}
          style={{ width: size, height: size, borderRadius: radius, backgroundColor: dark ? ChatDark.surfaceAlt : '#E9EDEF' }}
          contentFit="cover"
          transition={90}
          onError={() => setFailedUri(uri)}
        />
      ) : (
        <View
          style={{
            width: size,
            height: size,
            borderRadius: radius,
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: isGroup ? '#00A884' : dark ? '#3D5A50' : '#6C757D',
          }}
        >
          {isGroup ? (
            <MaterialCommunityIcons name="account-group" size={size * 0.44} color="#FFFFFF" />
          ) : (
            <Text style={[styles.letter, { fontSize: size * 0.38 }]}>{initial}</Text>
          )}
        </View>
      )}

      {badge ? (
        <View
          style={[
            styles.badge,
            dark && styles.badgeDark,
            {
              width: badgeSize,
              height: badgeSize,
              borderRadius: badgeSize / 2 + 1,
            },
          ]}
        >
          <FontAwesome name="whatsapp" size={badgeSize * 0.62} color="#FFFFFF" />
        </View>
      ) : null}
    </View>
  );
};

const baseStyles = StyleSheet.create({
  wrap: {
    position: 'relative',
  },
  letter: {
    color: '#FFFFFF',
    fontWeight: '700',
  },
  badge: {
    position: 'absolute',
    bottom: -1,
    left: -1,
    backgroundColor: '#25D366',
    borderWidth: 1.5,
    borderColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeDark: {
    borderColor: ChatDark.bg,
  },
});

export const ChatAvatar = React.memo(ChatAvatarComponent);
