import { useEffect, useRef, useState } from 'react';
import { Modal, Pressable, Text, View, useWindowDimensions } from 'react-native';
import { C, F } from '@/constants/translationStyles';

export type SubOption = { key: string; label: string; hint?: string };

export function SubtitleDownloadMenu({ options, busyKey, disabled, onPick }: {
  options: SubOption[]; busyKey: string | null; disabled: boolean; onPick: (key: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const triggerRef = useRef<View | null>(null);
  const win = useWindowDimensions();
  useEffect(() => { if (disabled) setOpen(false); }, [disabled]);
  const openMenu = () => {
    const node = triggerRef.current;
    if (!node) { setAnchor(null); setOpen(true); return; }
    node.measureInWindow((x, y, w, h) => { setAnchor({ x, y, w, h }); setOpen(true); });
  };
  const MENU_W = 240;
  const menuH = options.length * 52 + 12;
  const pos = (() => {
    if (!anchor) return { top: Math.max(16, win.height / 2 - menuH / 2), left: Math.max(8, (win.width - MENU_W) / 2) };
    const left = Math.min(Math.max(8, anchor.x + anchor.w / 2 - MENU_W / 2), Math.max(8, win.width - MENU_W - 8));
    const below = anchor.y + anchor.h + 4;
    const top = below + menuH <= win.height - 8 ? below : Math.max(8, anchor.y - menuH - 4);
    return { top, left };
  })();
  const busy = options.some((o) => o.key === busyKey);
  return (
    <View>
      <View ref={triggerRef} collapsable={false}>
      <Pressable accessibilityRole="button" accessibilityLabel="Download subtitles" accessibilityState={{ disabled, expanded: open }} disabled={disabled}
        testID="subtitle-download-trigger" onPress={openMenu}
        style={{ minHeight: 48, borderRadius: 24, borderWidth: 1, borderColor: C.line, backgroundColor: C.white, alignItems: 'center', justifyContent: 'center', opacity: disabled ? 0.6 : 1 }}>
        <Text style={{ fontFamily: F.bold, fontSize: 16, color: C.ink }}>{busy ? 'Downloading…' : 'Download subtitles'}</Text>
      </Pressable>
      </View>
      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <Pressable accessibilityLabel="Close menu" onPress={() => setOpen(false)} style={{ flex: 1 }}>
          <View accessibilityRole="menu" onStartShouldSetResponder={() => true} style={{ position: 'absolute', top: pos.top, left: pos.left, width: MENU_W, elevation: 8, shadowColor: '#24173A', shadowOpacity: 0.16, shadowRadius: 14, shadowOffset: { width: 0, height: 8 }, padding: 6, borderRadius: 16, backgroundColor: C.white, borderWidth: 1, borderColor: C.line }}>
            {options.map((o) => (
              <Pressable key={o.key} accessibilityRole="menuitem" accessibilityLabel={o.hint ? `${o.label}, ${o.hint}` : o.label} testID={`subtitle-download-${o.key}`}
                disabled={disabled} onPress={() => { if (disabled) return; setOpen(false); onPick(o.key); }}
                style={({ pressed }) => ({ minHeight: 48, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 12, justifyContent: 'center', backgroundColor: pressed ? C.mist : 'transparent' })}>
                <Text style={{ fontFamily: F.bold, fontSize: 15, color: C.ink }}>{o.label}</Text>
                {!!o.hint && <Text style={{ fontFamily: F.regular, fontSize: 12, color: C.grey }}>{o.hint}</Text>}
              </Pressable>
            ))}
          </View>
        </Pressable>
      </Modal>
    </View>
  );
}
