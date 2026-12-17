import React from 'react';
import { View, TextInput, StyleSheet, TouchableOpacity } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Colors, ChatDark } from '../constants/theme';
import { isRTL, t, useDirStyles } from '../services/i18n';

interface SearchBarProps {
  value: string;
  onChangeText: (text: string) => void;
  onClear?: () => void;
  placeholder?: string;
  dark?: boolean;
}

export const SearchBar: React.FC<SearchBarProps> = ({
  value,
  onChangeText,
  onClear,
  placeholder = t('البحث في المحادثات...'),
  dark = false,
}) => {
  const dl = useDirStyles(baseDl);
  const styles = useDirStyles(baseStyles);
  const iconColor = dark ? ChatDark.meta : '#8696A0';
  return (
    <View style={[styles.container, dark && dl.container]}>
      <View style={[styles.searchBox, dark && dl.searchBox]}>
        <Ionicons name="search-outline" size={18} color={iconColor} style={styles.searchIcon} />
        <TextInput
          style={[styles.input, dark && dl.input]}
          value={value}
          onChangeText={onChangeText}
          placeholder={placeholder}
          placeholderTextColor={iconColor}
          textAlign={isRTL() ? 'right' : 'left'}
          returnKeyType="search"
        />
        {value.length > 0 && (
          <TouchableOpacity
            onPress={() => {
              onChangeText('');
              if (onClear) onClear();
            }}
            style={styles.clearBtn}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          >
            <Ionicons name="close-circle" size={17} color={iconColor} />
          </TouchableOpacity>
        )}
      </View>
    </View>
  );
};

const baseStyles = StyleSheet.create({
  container: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    backgroundColor: '#FFFFFF',
  },
  searchBox: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    backgroundColor: '#F0F2F5',
    borderRadius: 21,
    paddingHorizontal: 13,
    height: 42,
  },
  searchIcon: {
    marginLeft: 8,
  },
  input: {
    flex: 1,
    height: '100%',
    color: Colors.textPrimary,
    fontSize: 13,
    paddingVertical: 0,
  },
  clearBtn: {
    marginRight: 6,
  },
});

// «الوضع الداكن» — pill surfaces sit one step above the ChatDark canvas,
// same elevation language the chat composer uses.
const baseDl = StyleSheet.create({
  container: { backgroundColor: ChatDark.bg },
  searchBox: { backgroundColor: ChatDark.surface },
  input: { color: ChatDark.text },
});
