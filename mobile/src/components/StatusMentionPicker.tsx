import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Modal,
  Pressable,
  TextInput,
  TouchableOpacity,
  FlatList,
  Platform,
} from 'react-native';
import { Image } from 'expo-image';
import { Ionicons } from '@expo/vector-icons';
import { chatService } from '../services/chatService';
import { resolveUrl } from '../services/media';
import { Conversation } from '../types/crm';
import { t, tf, useDirStyles } from '../services/i18n';

/**
 * «الإشارة إلى جهات الاتصال» — WhatsApp's @-mention picker for statuses.
 * Shared by StatusComposer (text/voice) and StatusesScreen (media editor):
 * parents keep the picked items and pass their phones to postStatus. Max 5,
 * matching the engine/backend cap.
 */
export interface MentionPick {
  phone: string;
  name: string;
  avatar?: string | null;
}

export const MENTION_MAX = 5;

interface Props {
  visible: boolean;
  selected: MentionPick[];
  onChange: (items: MentionPick[]) => void;
  onClose: () => void;
}

export const StatusMentionPicker: React.FC<Props> = ({ visible, selected, onChange, onClose }) => {
  const styles = useDirStyles(baseStyles);
  const [contacts, setContacts] = useState<Conversation[]>([]);
  const [search, setSearch] = useState('');
  const loaded = useRef(false);

  // Render-phase reset — clears the search each time the sheet reopens
  // (same pattern StatusComposer uses for its per-open state).
  const [wasVisible, setWasVisible] = useState(false);
  if (visible !== wasVisible) {
    setWasVisible(visible);
    if (!visible) setSearch('');
  }

  useEffect(() => {
    if (!visible || loaded.current) return;
    loaded.current = true;
    void (async () => {
      try {
        const res = await chatService.getConversations({ per_page: 300 });
        setContacts(
          (res?.conversations || []).filter(
            (c) => c.contact_jid && !c.contact_jid.endsWith('@g.us') && !c.contact_jid.endsWith('@newsletter')
          )
        );
      } catch {}
    })();
  }, [visible]);

  const filtered = useMemo(() => {
    const q = search.trim();
    if (!q) return contacts;
    return contacts.filter(
      (c) => (c.contact_name || '').includes(q) || (c.contact_phone || '').includes(q)
    );
  }, [contacts, search]);

  const selectedPhones = useMemo(() => new Set(selected.map((m) => m.phone)), [selected]);

  const toggle = (c: Conversation) => {
    const phone = c.contact_phone || (c.contact_jid || '').replace(/\D/g, '');
    if (!phone) return;
    if (selectedPhones.has(phone)) {
      onChange(selected.filter((m) => m.phone !== phone));
    } else if (selected.length < MENTION_MAX) {
      onChange([
        ...selected,
        { phone, name: c.contact_name || `+${phone}`, avatar: c.contact_avatar },
      ]);
    }
  };

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />
        <View style={styles.sheet}>
          <View style={styles.header}>
            <Text style={styles.title}>{t('الإشارة إلى جهات الاتصال')}</Text>
            <Pressable onPress={onClose} hitSlop={12} style={styles.doneBtn}>
              <Ionicons name="checkmark" size={24} color="#FFFFFF" />
            </Pressable>
          </View>
          <Text style={styles.hint}>
            {tf('جهات الاتصال المشار إليها ستتلقى إشعاراً بحالتك — {} كحد أقصى', MENTION_MAX)}
          </Text>

          {selected.length > 0 && (
            <View style={styles.chipsRow}>
              {selected.map((m) => (
                <Pressable key={m.phone} style={styles.chip} onPress={() => onChange(selected.filter((x) => x.phone !== m.phone))}>
                  <Text style={styles.chipText} numberOfLines={1}>{m.name}</Text>
                  <Ionicons name="close-circle" size={14} color="rgba(255,255,255,0.75)" />
                </Pressable>
              ))}
            </View>
          )}

          <TextInput
            style={styles.search}
            placeholder={t('بحث…')}
            placeholderTextColor="rgba(255,255,255,0.5)"
            value={search}
            onChangeText={setSearch}
          />
          <FlatList
            data={filtered}
            keyExtractor={(c) => String(c.id)}
            style={{ flex: 1 }}
            keyboardShouldPersistTaps="handled"
            renderItem={({ item: c }) => {
              const phone = c.contact_phone || (c.contact_jid || '').replace(/\D/g, '');
              const sel = selectedPhones.has(phone);
              const capped = !sel && selected.length >= MENTION_MAX;
              return (
                <TouchableOpacity
                  style={[styles.row, capped && { opacity: 0.4 }]}
                  onPress={() => toggle(c)}
                  disabled={capped}
                >
                  <View style={styles.avatar}>
                    {c.contact_avatar ? (
                      <Image source={{ uri: resolveUrl(c.contact_avatar) ?? undefined }} style={styles.avatarImg} />
                    ) : (
                      <Ionicons name="person" size={18} color="rgba(255,255,255,0.6)" />
                    )}
                  </View>
                  <Text style={styles.name} numberOfLines={1}>
                    {c.contact_name || `+${phone}`}
                  </Text>
                  <Ionicons
                    name={sel ? 'checkmark-circle' : 'ellipse-outline'}
                    size={22}
                    color={sel ? '#25D366' : 'rgba(255,255,255,0.4)'}
                  />
                </TouchableOpacity>
              );
            }}
          />
        </View>
      </View>
    </Modal>
  );
};

const baseStyles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.55)', justifyContent: 'flex-end' },
  sheet: {
    backgroundColor: '#1F2C34',
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
    maxHeight: '78%',
    minHeight: '55%',
    paddingBottom: Platform.OS === 'ios' ? 30 : 14,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingTop: 16,
    paddingBottom: 4,
  },
  title: { color: '#FFFFFF', fontSize: 16, fontWeight: '700' },
  doneBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: '#25D366',
    alignItems: 'center',
    justifyContent: 'center',
  },
  hint: {
    color: 'rgba(255,255,255,0.55)',
    fontSize: 12,
    paddingHorizontal: 16,
    paddingBottom: 8,
    textAlign: 'right',
  },
  chipsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    paddingHorizontal: 14,
    paddingBottom: 8,
  },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: 'rgba(37,211,102,0.22)',
    borderRadius: 14,
    paddingHorizontal: 10,
    paddingVertical: 5,
    maxWidth: 180,
  },
  chipText: { color: '#FFFFFF', fontSize: 12.5, fontWeight: '600' },
  search: {
    marginHorizontal: 14,
    marginBottom: 6,
    backgroundColor: 'rgba(255,255,255,0.08)',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    color: '#FFFFFF',
    fontSize: 14,
    textAlign: 'right',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  avatar: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: 'rgba(255,255,255,0.1)',
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  avatarImg: { width: 40, height: 40 },
  name: { flex: 1, color: '#FFFFFF', fontSize: 15, textAlign: 'right' },
});
