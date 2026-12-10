import React, { useEffect, useRef } from 'react';
import { Modal, View, Text, Pressable, StyleSheet, Animated, Easing, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Path, Rect, Circle } from 'react-native-svg';
import { C, F } from '../constants/translationStyles';

type Props = { visible: boolean; onClose: () => void; onSignIn: () => void };
const AMBER = '#F4A62A';

function GiftArt() {
  return (
    <Svg width={84} height={64} viewBox="0 0 84 64" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Rect x={6} y={8} width={5} height={10} rx={1.5} fill="#B04A7A" transform="rotate(-25 8 13)" />
      <Circle cx={74} cy={10} r={3.5} fill="#3D7BD9" />
      <Rect x={70} y={30} width={5} height={10} rx={1.5} fill={AMBER} transform="rotate(30 72 35)" />
      <Circle cx={12} cy={40} r={3} fill="#2E7D5B" />
      <Path d="M62 4l2 4 4 1-4 2-2 4-2-4-4-2 4-1z" fill={AMBER} />
      <Rect x={24} y={30} width={36} height={30} rx={4} fill={C.ink} />
      <Rect x={20} y={22} width={44} height={11} rx={3} fill="#4A2C4F" />
      <Rect x={38} y={22} width={8} height={38} fill={AMBER} />
      <Path d="M42 22c-6-10-16-8-14-2 1 3 8 3 14 2zM42 22c6-10 16-8 14-2-1 3-8 3-14 2z" fill={AMBER} />
    </Svg>
  );
}

export function GuestGiftPopup({ visible, onClose, onSignIn }: Props) {
  const { height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const y = useRef(new Animated.Value(height)).current;
  const pop = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (!visible) return;
    y.setValue(height); pop.setValue(0);
    Animated.parallel([
      Animated.timing(y, { toValue: 0, duration: 500, easing: Easing.out(Easing.cubic), useNativeDriver: true }),
      Animated.sequence([
        Animated.timing(pop, { toValue: 1.2, duration: 600, easing: Easing.out(Easing.ease), useNativeDriver: true }),
        Animated.timing(pop, { toValue: 1, duration: 400, useNativeDriver: true }),
      ]),
    ]).start();
  }, [visible, height, y, pop]);

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <View style={s.dim}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityLabel="Close" />
        <Animated.View style={[s.pop, { paddingBottom: 28 + insets.bottom, transform: [{ translateY: y }] }]} accessibilityViewIsModal>
          <Animated.View style={{ transform: [{ scale: pop }, { rotate: pop.interpolate({ inputRange: [0, 1], outputRange: ['-20deg', '0deg'] }) }] }}>
            <GiftArt />
          </Animated.View>
          <Text style={s.h3} accessibilityRole="header">5 free minutes added</Text>
          <Text style={s.p}>Translate any video or voice note. No sign-up needed.</Text>
          <Pressable testID="guest-gift-okay" onPress={onClose} accessibilityRole="button"
            style={({ pressed }) => [s.btn, pressed && { opacity: 0.85 }]}>
            <Text style={s.btnText}>Okay</Text>
          </Pressable>
          <Pressable testID="guest-gift-signin" onPress={onSignIn} accessibilityRole="link" hitSlop={10} style={{ marginTop: 14 }}>
            <Text style={s.link}>Sign in to save across devices</Text>
          </Pressable>
        </Animated.View>
      </View>
    </Modal>
  );
}

export default GuestGiftPopup;

const s = StyleSheet.create({
  dim: { flex: 1, backgroundColor: 'rgba(27,18,41,0.45)', justifyContent: 'flex-end' },
  pop: { backgroundColor: C.paper, borderTopLeftRadius: 28, borderTopRightRadius: 28, paddingHorizontal: 24, paddingTop: 24, alignItems: 'center', width: '100%', maxWidth: 560, alignSelf: 'center' },
  h3: { color: C.ink, fontFamily: F.display, fontSize: 24, marginTop: 6, textAlign: 'center' },
  p: { color: '#6B6274', fontFamily: F.regular, fontSize: 15, lineHeight: 21, textAlign: 'center', marginTop: 8, marginBottom: 18 },
  btn: { alignSelf: 'stretch', height: 54, borderRadius: 27, backgroundColor: AMBER, alignItems: 'center', justifyContent: 'center' },
  btnText: { color: C.ink, fontFamily: F.display, fontSize: 17 },
  link: { color: '#8A5300', fontFamily: F.bold, fontSize: 14, textAlign: 'center' },
});
