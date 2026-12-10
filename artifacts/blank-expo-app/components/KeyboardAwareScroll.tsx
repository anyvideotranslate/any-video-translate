import { Platform, ScrollView, TextInput, type ScrollViewProps } from 'react-native';
import { KeyboardAwareScrollView as NativeKeyboardAwareScrollView } from 'react-native-keyboard-controller';

// The root KeyboardProvider tracks both keyboard movement and focused inputs.
// Use its native focus measurements rather than Fabric-incompatible numeric refs.
export function KeyboardAwareScrollView(props: ScrollViewProps) {
  if (Platform.OS === 'web') {
    return <ScrollView keyboardShouldPersistTaps="handled" {...props} />;
  }
  return (
    <NativeKeyboardAwareScrollView
      bottomOffset={24}
      extraKeyboardSpace={24}
      keyboardShouldPersistTaps="handled"
      {...props}
    />
  );
}

export { TextInput };