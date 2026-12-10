import { useEffect, useRef, useState } from 'react';
import { Animated, Text } from 'react-native';
import { C, F } from '@/constants/translationStyles';

/** Receives a new notice for every completed export, including repeated saves. */
export function SaveToast({ notice }: { notice: { text: string; error: boolean } | null }) {
  const opacity = useRef(new Animated.Value(0)).current;
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!notice || notice.error) {
      setVisible(false);
      return;
    }
    setVisible(true);
    opacity.setValue(1);
    const animation = Animated.sequence([
      Animated.delay(1750),
      Animated.timing(opacity, { toValue: 0, duration: 250, useNativeDriver: true }),
    ]);
    animation.start(({ finished }) => { if (finished) setVisible(false); });
    return () => { animation.stop(); };
  }, [notice, opacity]);

  if (!visible || !notice || notice.error) return null;
  return (
    <Animated.View pointerEvents="none" accessibilityLiveRegion="polite"
      style={{ position: 'absolute', bottom: 20, left: 20, right: 20, zIndex: 10,
        opacity, alignItems: 'center' }}>
      <Text style={{ color: C.white, backgroundColor: C.ink, fontFamily: F.medium,
        fontSize: 14, lineHeight: 20, paddingVertical: 12, paddingHorizontal: 18,
        borderRadius: 22, overflow: 'hidden', textAlign: 'center' }}>
        {notice.text.startsWith('Saved') ? `✓ ${notice.text}` : notice.text}
      </Text>
    </Animated.View>
  );
}
