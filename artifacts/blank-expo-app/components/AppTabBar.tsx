import { Pressable, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Circle, Path, Rect } from 'react-native-svg';

import { C, F } from '@/constants/translationStyles';

export type AppTab = 'Translate' | 'Library' | 'Credits' | 'Me';
const TABS: AppTab[] = ['Translate', 'Library', 'Credits', 'Me'];

function TabIcon({ tab, color }: { tab: AppTab; color: string }) {
  const p = { fill: 'none', stroke: color, strokeWidth: 1.8, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };
  return (
    <Svg width={22} height={22} viewBox="0 0 24 24">
      {tab === 'Translate' && <><Path d="M4 6h9M8.5 4v2M11 6c-.8 3.5-3 6-6 7.5M6.5 9.5c1.2 1.8 2.8 3 4.5 3.5M13 20l4-9 4 9M14.3 17h5.4" {...p} /></>}
      {tab === 'Library' && <><Rect x="4" y="5" width="16" height="11" rx="2.5" {...p} /><Path d="M7 19.5h10M10.5 8.8v3.4l3-1.7z" {...p} /></>}
      {tab === 'Credits' && <><Circle cx="12" cy="12" r="8" {...p} /><Path d="M12 8v8M9 10.5c0-1.2 1.3-2 3-2s3 .8 3 2-1.3 1.6-3 1.6-3 .6-3 1.8 1.3 2 3 2 3-.8 3-2" {...p} /></>}
      {tab === 'Me' && <><Circle cx="12" cy="8" r="4" {...p} /><Path d="M4 20c1.5-3.5 4.5-5 8-5s6.5 1.5 8 5" {...p} /></>}
    </Svg>
  );
}

const TAB_LABEL: Record<AppTab, string> = { Translate: 'Translate', Library: 'Library', Credits: 'Minutes', Me: 'Me' };

export function AppTabBar({ active, onChange }: { active: AppTab; onChange: (tab: AppTab) => void }) {
  const insets = useSafeAreaInsets();
  return (
    <View
      accessibilityRole="tablist"
      style={{ height: 78 + insets.bottom, paddingTop: 8, paddingHorizontal: 8, paddingBottom: 14 + insets.bottom, backgroundColor: C.white, borderTopWidth: 1, borderTopColor: C.border, flexDirection: 'row' }}
    >
      {TABS.map((tab) => {
        const selected = tab === active;
        return (
          <Pressable
            key={tab}
            accessibilityRole="tab"
            accessibilityLabel={TAB_LABEL[tab]}
            accessibilityState={{ selected }}
            aria-selected={selected}
            onPress={() => onChange(tab)}
            testID={`tab-${tab.toLowerCase()}`}
            style={{ flex: 1, minWidth: 0, minHeight: 48, alignItems: 'center', gap: 4 }}
          >
            <View style={{ width: 48, height: 32, borderRadius: 16, backgroundColor: selected ? C.mist : 'transparent', alignItems: 'center', justifyContent: 'center' }}>
              <TabIcon tab={tab} color={selected ? C.ink : C.grey} />
            </View>
            <Text style={{ fontFamily: selected ? F.bold : F.medium, fontSize: 12, color: selected ? C.ink : C.grey }} numberOfLines={1}>{TAB_LABEL[tab]}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}
