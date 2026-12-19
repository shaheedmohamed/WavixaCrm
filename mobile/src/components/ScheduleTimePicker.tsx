/**
 * WhatsApp-style drumroll date+time picker for scheduled messages —
 * date / hour / minute / am-pm wheels with snap scrolling, exactly the
 * sheet the owner screenshotted («زي الواتساب بالظبط»). Pure RN — the
 * project carries no picker library, and adding a native one would force
 * a new binary for a pure-UI need.
 *
 * Range contract: the backend accepts now+1min … now+30days; the wheels
 * cover the same window so a composed time is never server-rejected.
 */
import React, { useMemo, useRef, useState, useCallback, useEffect } from 'react';
import { ScrollView, StyleSheet, Text, View, NativeScrollEvent, NativeSyntheticEvent } from 'react-native';
import { ChatDark } from '../constants/theme';
import { t, locale } from '../services/i18n';

const ITEM_H = 44;
const VISIBLE = 5;
const PAD = ((VISIBLE - 1) / 2) * ITEM_H;

type Props = {
  dark: boolean;
  onChange: (when: Date) => void;
};

type Sel = { day: number; hour: number; minute: number; pm: number };

const clampIdx = (v: number, len: number) => Math.max(0, Math.min(len - 1, v));

export default function ScheduleTimePicker({ dark, onChange }: Props) {
  // Day 0 = today … day 29 — the backend's 30-day ceiling. The clock reads
  // below are mount-time snapshots: a drumroll picker must NOT rebase while
  // the user is spinning it, so useNow's ticking clock is wrong here and
  // the purity rule is knowingly waived.
  const days = useMemo(() => {
    const arr: { date: Date; label: string }[] = [];
    const now = new Date();
    const fmt = new Intl.DateTimeFormat(locale(), { weekday: 'short', day: 'numeric', month: 'short' });
    for (let i = 0; i < 30; i++) {
      const d = new Date(now);
      d.setDate(now.getDate() + i);
      arr.push({
        date: d,
        label: i === 0 ? t('اليوم') : i === 1 ? t('غداً') : fmt.format(d),
      });
    }
    return arr;
  }, []);

  const hours = useMemo(() => Array.from({ length: 12 }, (_, i) => String(i + 1)), []);
  const minutes = useMemo(() => Array.from({ length: 60 }, (_, i) => String(i).padStart(2, '0')), []);
  const meridiem = useMemo(() => [t('ص'), t('م')], []);

  const [sel, setSel] = useState<Sel>(() => {
    // Initial selection: one hour from now, rounded to the next 5 minutes —
    // a sensible default that is never in the past.
    const d = new Date(Date.now() + 3600_000);
    d.setMinutes(Math.ceil(d.getMinutes() / 5) * 5, 0, 0);
    if (d.getMinutes() >= 60) {
      d.setMinutes(0);
      d.setHours(d.getHours() + 1);
    }
    const h24 = d.getHours();
    return {
      day: 0,
      hour: h24 % 12 === 0 ? 11 : (h24 % 12) - 1, // index into 1..12
      minute: d.getMinutes(),
      pm: h24 >= 12 ? 1 : 0,
    };
  });

  const emit = useCallback(
    (next: Sel) => {
      const base = days[next.day]?.date ?? new Date();
      const out = new Date(base);
      let h = (next.hour + 1) % 12; // 1..12 → 0..11
      if (next.pm === 1) h += 12;
      out.setHours(h, next.minute, 0, 0);
      // Past times are meaningless — rolling into «tomorrow same time» is
      // what a user expects when they spin the hour wheel backwards.
      if (out.getTime() < Date.now() + 30_000) {
        out.setDate(out.getDate() + 1);
      }
      onChange(out);
    },
    [days, onChange]
  );

  const emitRef = useRef(emit);
  useEffect(() => {
    emitRef.current = emit;
  }, [emit]);
  useEffect(() => {
    emitRef.current(sel);
    // Mount-only emit so the parent always holds a valid initial time.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const scrolledOnce = useRef<Record<string, boolean>>({});

  const settle = useCallback(
    (key: string, len: number) => (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      const idx = clampIdx(Math.round(e.nativeEvent.contentOffset.y / ITEM_H), len);
      setSel((prev) => {
        const cur = key === 'day' ? prev.day : key === 'hour' ? prev.hour : key === 'minute' ? prev.minute : prev.pm;
        if (cur === idx) return prev;
        const next = { ...prev, [key]: idx } as Sel;
        emitRef.current(next);
        return next;
      });
    },
    []
  );

  const renderCol = (key: 'day' | 'hour' | 'minute' | 'pm', labels: string[], flex?: number) => {
    const selected = key === 'day' ? sel.day : key === 'hour' ? sel.hour : key === 'minute' ? sel.minute : sel.pm;
    return (
      <View key={key} style={[st.col, flex ? { flex } : null]}>
        <ScrollView
          ref={(r) => {
            // Initial scroll position — once per column, straight after mount.
            if (r && !scrolledOnce.current[key] && selected > 0) {
              scrolledOnce.current[key] = true;
              setTimeout(() => r.scrollTo({ y: selected * ITEM_H, animated: false }), 0);
            }
          }}
          showsVerticalScrollIndicator={false}
          snapToInterval={ITEM_H}
          decelerationRate="fast"
          nestedScrollEnabled
          contentContainerStyle={{ paddingVertical: PAD }}
          onMomentumScrollEnd={settle(key, labels.length)}
          onScrollEndDrag={settle(key, labels.length)}
        >
          {labels.map((lb, i) => (
            <View key={`${key}-${i}`} style={st.item}>
              <Text
                numberOfLines={1}
                style={[
                  st.itemText,
                  dark && st.itemTextDark,
                  i === selected && st.itemTextSel,
                  i === selected && dark && st.itemTextSelDark,
                ]}
              >
                {lb}
              </Text>
            </View>
          ))}
        </ScrollView>
      </View>
    );
  };

  return (
    <View style={[st.wrap, dark && st.wrapDark]}>
      <View style={[st.selectionBar, dark && st.selectionBarDark]} pointerEvents="none" />
      <View style={st.row}>
        {renderCol('day', days.map((x) => x.label), 2.4)}
        {renderCol('hour', hours, 1)}
        {renderCol('minute', minutes, 1)}
        {renderCol('pm', meridiem, 1)}
      </View>
    </View>
  );
}

const st = StyleSheet.create({
  wrap: {
    height: ITEM_H * VISIBLE,
    overflow: 'hidden',
    borderRadius: 12,
    backgroundColor: '#F6F7F8',
    marginTop: 10,
  },
  wrapDark: { backgroundColor: ChatDark.insetBg },
  row: { flexDirection: 'row', height: '100%' },
  col: { height: '100%' },
  item: {
    height: ITEM_H,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 4,
  },
  itemText: { fontSize: 15, color: '#8A939B', fontWeight: '500' },
  itemTextDark: { color: ChatDark.meta },
  itemTextSel: { color: '#111B21', fontWeight: '800', fontSize: 16 },
  itemTextSelDark: { color: ChatDark.text },
  selectionBar: {
    position: 'absolute',
    top: PAD,
    left: 6,
    right: 6,
    height: ITEM_H,
    borderRadius: 9,
    backgroundColor: 'rgba(0, 168, 132, 0.09)',
    zIndex: 0,
  },
  selectionBarDark: { backgroundColor: 'rgba(0, 168, 132, 0.16)' },
});
