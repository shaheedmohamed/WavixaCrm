import React, { useCallback, useMemo } from 'react';
import { Text, StyleSheet } from 'react-native';
import { MentionRef } from '../types/crm';
import { ChatDark } from '../constants/theme';
import { dirStyles, useDirStyles } from '../services/i18n';
import { requestOpenUrl } from '../services/linkConfirm';

const URL_RE = /(https?:\/\/[^\s<>"']+|www\.[^\s<>"']+)/gi;
const IS_URL_RE = /^(https?:\/\/[^\s<>"']+|www\.[^\s<>"']+)$/i;
const TOKEN_RE = /(\*[^*\n]+\*|_[^_\n]+_|~[^~\n]+~|```[^`]+```)/g;
const MENTION_RE = /(@\d{5,20})/g;
// Phone-like runs: optional + then digits (ASCII or Arabic-Indic) allowing
// spaces, dots, dashes and parens as separators. The digit-count check below
// (8–15, same as the backend's startConversation minimum) filters out short
// runs, and date shapes like 2026-12-03 are rejected by DATEISH_RE.
const PHONE_RE = /\+?[0-9٠-٩۰-۹][0-9٠-٩۰-۹\s().\-]{6,}[0-9٠-٩۰-۹]/g;
const DATEISH_RE = /^\+?\d{1,4}[-.\/\s]\d{1,2}[-.\/\s]\d{1,4}$/;

// Eastern Arabic (٠-٩) and Extended Arabic-Indic (۰-۹) digits both encode
// their value in the code point's low nibble.
const toAsciiDigits = (s: string) =>
  s.replace(/[٠-٩۰-۹]/g, (c) => String(c.charCodeAt(0) & 0xf));

const isPhoneLike = (seg: string) => {
  const ascii = toAsciiDigits(seg);
  if (DATEISH_RE.test(ascii)) return false;
  const digits = ascii.replace(/\D/g, '');
  if (ascii.trim().startsWith('+')) return digits.length >= 8 && digits.length <= 15;
  return digits.length >= 10 && digits.length <= 15;
};

interface Props {
  text: string;
  isOutgoing?: boolean;
  style?: object;
  mentions?: MentionRef[] | null;
  onPressMention?: (m: MentionRef) => void;
  // Tap on a phone number — opens that customer's chat (normalized digits).
  onPressPhone?: (phone: string) => void;
  /** WhatsApp-dark palette on the waDark wallpaper. */
  dark?: boolean;
}

/** Renders message text with tappable links and WhatsApp-style formatting
 *  (*bold*, _italic_, ~strike~, ```mono```). */
const MessageTextComponent: React.FC<Props> = ({ text, isOutgoing = false, style, mentions, onPressMention, onPressPhone, dark = false }) => {
  const styles = useDirStyles(baseStyles);
  const openUrl = useCallback((url: string) => {
    const href = url.startsWith('http') ? url : `https://${url}`;
    requestOpenUrl(href);
  }, []);

  const nodes = useMemo(() => {
    if (!text) return null;

    // WhatsApp writes mentions as bare "@digits" (PN or LID); the backend ships
    // the resolved list so a token only becomes a chip when it matches a real
    // mention, never a random "@12345" in ordinary text.
    const mentionByDigits = new Map<string, MentionRef>();
    for (const m of mentions || []) {
      const d = (m.jid || '').split('@')[0].replace(/\D/g, '');
      if (d) mentionByDigits.set(d, m);
    }

    const linkColor = dark ? ChatDark.link : '#027EB5';

    const renderPhones = (piece: string, keyPrefix: string) => {
      if (!onPressPhone) return piece;
      const out: React.ReactNode[] = [];
      let last = 0;
      for (const m of piece.matchAll(PHONE_RE)) {
        const start = m.index!;
        const seg = m[0];
        if (piece[start - 1] === '@' || !isPhoneLike(seg)) continue;
        if (start > last) {
          out.push(<Text key={`${keyPrefix}-t${last}`}>{piece.slice(last, start)}</Text>);
        }
        const digits = toAsciiDigits(seg).replace(/\D/g, '');
        out.push(
          <Text
            key={`${keyPrefix}-p${start}`}
            style={[dirStyles(baseStyles).link, { color: linkColor }]}
            onPress={() => onPressPhone(digits)}
            suppressHighlighting={false}
          >
            {seg}
          </Text>
        );
        last = start + seg.length;
      }
      if (last < piece.length) {
        out.push(<Text key={`${keyPrefix}-t${last}`}>{piece.slice(last)}</Text>);
      }
      return out.length ? out : piece;
    };

    const parts = text.split(URL_RE);
    const result: React.ReactNode[] = [];

    const renderFormatted = (segment: string, keyPrefix: string) => {
      const chunks = segment.split(TOKEN_RE);
      return chunks.map((chunk, i) => {
        const key = `${keyPrefix}-${i}`;
        if (!chunk) return null;

        if (chunk.length > 2 && chunk.startsWith('*') && chunk.endsWith('*')) {
          return (
            <Text key={key} style={dirStyles(baseStyles).bold}>
              {chunk.slice(1, -1)}
            </Text>
          );
        }
        if (chunk.length > 2 && chunk.startsWith('_') && chunk.endsWith('_')) {
          return (
            <Text key={key} style={dirStyles(baseStyles).italic}>
              {chunk.slice(1, -1)}
            </Text>
          );
        }
        if (chunk.length > 2 && chunk.startsWith('~') && chunk.endsWith('~')) {
          return (
            <Text key={key} style={dirStyles(baseStyles).strike}>
              {chunk.slice(1, -1)}
            </Text>
          );
        }
        if (chunk.length > 5 && chunk.startsWith('```') && chunk.endsWith('```')) {
          return (
            <Text key={key} style={[dirStyles(baseStyles).mono, dark && dirStyles(baseStyles).monoDark]}>
              {chunk.slice(3, -3)}
            </Text>
          );
        }
        if (mentionByDigits.size === 0) {
          return <Text key={key}>{renderPhones(chunk, key)}</Text>;
        }
        return chunk.split(MENTION_RE).map((piece, j) => {
          const mkey = `${key}-${j}`;
          if (!piece) return null;
          const mt = piece.match(/^@(\d{5,20})$/);
          const mention = mt ? mentionByDigits.get(mt[1]) : undefined;
          if (!mention) return <Text key={mkey}>{renderPhones(piece, mkey)}</Text>;
          const label = mention.name
            ? `@${mention.name}`
            : mention.phone
              ? `@⁦+${mention.phone}⁩`
              : `⁦${piece}⁩`;
          return (
            <Text key={mkey} style={[dirStyles(baseStyles).mention, dark && dirStyles(baseStyles).mentionDark]} onPress={() => onPressMention?.(mention)}>
              {label}
            </Text>
          );
        });
      });
    };

    parts.forEach((part, idx) => {
      if (!part) return;
      if (IS_URL_RE.test(part)) {
        result.push(
          <Text
            key={`url-${idx}`}
            style={[dirStyles(baseStyles).link, { color: linkColor }]}
            onPress={() => openUrl(part)}
            suppressHighlighting={false}
          >
            {part}
          </Text>
        );
      } else {
        result.push(...renderFormatted(part, `seg-${idx}`));
      }
    });
    return result;
  }, [text, mentions, onPressMention, onPressPhone, openUrl, dark]);

  if (!text || !nodes) return null;

  return (
    <Text style={[styles.text, dark && styles.textDark, style]}>
      {nodes}
    </Text>
  );
};

const baseStyles = StyleSheet.create({
  text: {
    fontSize: 15,
    color: '#111B21',
    lineHeight: 21,
    textAlign: 'right',
    writingDirection: 'auto',
  },
  textDark: {
    color: ChatDark.text,
  },
  link: {
    textDecorationLine: 'underline',
    fontWeight: '600',
  },
  mention: {
    color: '#1C86C8',
    fontWeight: '700',
  },
  mentionDark: {
    color: ChatDark.link,
  },
  bold: { fontWeight: '800' },
  italic: { fontStyle: 'italic' },
  strike: { textDecorationLine: 'line-through' },
  mono: {
    fontFamily: 'monospace',
    backgroundColor: 'rgba(0,0,0,0.06)',
    color: '#111B21',
    fontSize: 12,
  },
  monoDark: {
    backgroundColor: 'rgba(255,255,255,0.12)',
    color: ChatDark.text,
  },
});

export const MessageText = React.memo(MessageTextComponent);
