import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, Easing, Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { C, F } from '@/constants/translationStyles';
import { formatSeconds } from '@/lib/billing-format';

export type NoMinutesPopupProps = {
  visible: boolean;
  remainingSeconds: number | null;
  onSignIn: () => void;
  onClose: () => void;
};

export function NoMinutesPopup({ visible, remainingSeconds, onSignIn, onClose }: NoMinutesPopupProps) {
  const valid = remainingSeconds !== null && Number.isSafeInteger(remainingSeconds) && remainingSeconds >= 0;
  const show = visible && valid;
  const [reduceMotion, setReduceMotion] = useState(false);
  const anim = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    let live = true;
    AccessibilityInfo.isReduceMotionEnabled?.().then((v) => { if (live) setReduceMotion(!!v); }).catch(() => {});
    return () => { live = false; };
  }, []);

  useEffect(() => {
    if (!show) { anim.setValue(0); return; }
    if (reduceMotion) { anim.setValue(1); return; }
    Animated.timing(anim, { toValue: 1, duration: 260, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start();
  }, [show, reduceMotion, anim]);

  if (!show) return null;
  const time = formatSeconds(remainingSeconds as number);
  const translateY = anim.interpolate({ inputRange: [0, 1], outputRange: [36, 0] });

  return (
    <Modal visible transparent animationType="none" statusBarTranslucent onRequestClose={onClose}>
      <View style={s.backdrop}>
        <Animated.View testID="no-minutes-popup" accessibilityViewIsModal style={[s.card, { opacity: anim, transform: [{ translateY }] }]}>
          <Pressable testID="no-minutes-close" accessibilityRole="button" accessibilityLabel="Close" hitSlop={10} onPress={onClose} style={s.close}>
            <Feather name="x" size={20} color={C.grey} />
          </Pressable>
          <View style={s.icon} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
            <Feather name="gift" size={22} color={C.deepViolet} />
          </View>
          <View accessible accessibilityRole="header" accessibilityLabel={`${time} free minutes left. Top up to continue.`}>
            <Text style={s.time}>{time}</Text>
            <Text style={s.text}>free minutes left. Top up to continue.</Text>
          </View>
          <Pressable testID="no-minutes-sign-in" accessibilityRole="button" accessibilityLabel="Sign in or sign up" onPress={onSignIn}
            style={({ pressed }) => [s.button, pressed && { opacity: 0.85 }]}>
            <Text style={s.buttonText}>Sign in or sign up</Text>
          </Pressable>
        </Animated.View>
      </View>
    </Modal>
  );
}

const s = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(36,23,58,0.45)', alignItems: 'center', justifyContent: 'flex-end', padding: 20, paddingBottom: 36 },
  card: { width: '100%', maxWidth: 380, backgroundColor: C.paper, borderRadius: 28, paddingHorizontal: 24, paddingTop: 26, paddingBottom: 24, alignItems: 'center', borderWidth: 1, borderColor: C.border },
  close: { position: 'absolute', top: 10, right: 10, width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', zIndex: 2 },
  icon: { width: 48, height: 48, borderRadius: 24, backgroundColor: C.mist, alignItems: 'center', justifyContent: 'center' },
  time: { fontFamily: F.display, fontSize: 56, lineHeight: 64, color: C.marigold, textAlign: 'center', marginTop: 12, fontVariant: ['tabular-nums'] },
  text: { fontFamily: F.medium, fontSize: 16, lineHeight: 23, color: C.ink, textAlign: 'center', marginTop: 2 },
  button: { alignSelf: 'stretch', minHeight: 52, borderRadius: 26, backgroundColor: C.marigold, alignItems: 'center', justifyContent: 'center', marginTop: 22 },
  buttonText: { fontFamily: F.bold, fontSize: 16, color: C.ink },
});
