import { BuildLabel } from '@/components/BuildLabel';
import { TranslationDiagnosticsButton } from '@/components/TranslationDiagnosticsButton';
import type { ReactNode } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import Svg, { Circle, Path } from 'react-native-svg';

import { C, F } from '@/constants/translationStyles';
import type { InfoPage } from '@/components/BrandChrome';
import type { AccountSection } from '@/components/AccountPanel';

type IconProps = { color?: string; size?: number; children: ReactNode };
function Icon({ color = C.grey, size = 20, children }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
      {children}
    </Svg>
  );
}
const Chevron = () => <Icon size={16}><Path d="M9 6l6 6-6 6" /></Icon>;
const icons = {
  person: <><Circle cx="12" cy="8" r="4" /><Path d="M4 20c1.5-3.5 4.5-5 8-5s6.5 1.5 8 5" /></>,
  language: <><Path d="M4 6h9M8.5 4v2M11 6c-.8 3.5-3 6-6 7.5M6.5 9.5c1.2 1.8 2.8 3 4.5 3.5M13 20l4-9 4 9M14.3 17h5.4" /></>,
  sound: <><Path d="M4 10v4h3.5l4.5 4V6L7.5 10z" /><Path d="M16 9.5a3.5 3.5 0 0 1 0 5M18.5 7a7 7 0 0 1 0 10" /></>,
  help: <><Circle cx="12" cy="12" r="8" /><Path d="M9.8 9.6a2.3 2.3 0 0 1 4.4.9c0 1.5-2.2 2-2.2 3.3M12 16.8h.01" /></>,
  shield: <><Path d="M12 4l7 3v5c0 4-3 7-7 8-4-1-7-4-7-8V7z" /></>,
  edit: <><Path d="M5 19l1-4L16 5l3 3L9 18z" /></>,
  mail: <><Path d="M4 7h16v11H4z" /><Path d="M4 8l8 6 8-6" /></>,
  lock: <><Path d="M6 11h12v9H6z" /><Path d="M9 11V8a3 3 0 0 1 6 0v3" /></>,
  trash: <><Path d="M5 7h14M10 7V5h4v2M7 7l1 13h8l1-13" /></>,
  gift: <><Path d="M4 10h16v10H4zM3 7h18v3H3zM12 7v13" /></>,
};

function Label({ children }: { children: string }) {
  return <Text accessibilityRole="header" style={{ paddingHorizontal: 6, fontFamily: F.medium, fontSize: 12, letterSpacing: 0.96, color: C.grey }}>{children.toUpperCase()}</Text>;
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <View style={{ gap: 6 }}>
      <Label>{title}</Label>
      <View style={{ borderRadius: 20, backgroundColor: C.white, overflow: 'hidden' }}>{children}</View>
    </View>
  );
}

function RowItem({ icon, label, value, onPress, testID, first, disabled }: {
  icon: ReactNode; label: string; value?: string; onPress: () => void; testID: string; first?: boolean; disabled?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={value ? `${label}, ${value}` : label}
      accessibilityState={{ disabled: !!disabled }}
      aria-disabled={!!disabled}
      disabled={disabled}
      onPress={onPress}
      testID={testID}
      style={{ minHeight: 56, paddingHorizontal: 16, paddingVertical: 8, flexDirection: 'row', alignItems: 'center', gap: 12, borderTopWidth: first ? 0 : 1, borderTopColor: C.line, opacity: disabled ? 0.55 : 1 }}
    >
      {icon}
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={{ fontFamily: F.regular, fontSize: 16, color: C.ink }}>{label}</Text>
        {value ? <Text numberOfLines={1} style={{ fontFamily: F.regular, fontSize: 14, color: C.grey, marginTop: 1 }}>{value}</Text> : null}
      </View>
      <Chevron />
    </Pressable>
  );
}

export function MePanel({ accountEmail, displayName, signedIn, passwordEnabled, version, onSignIn, onSignOut, onNavigate, onAccountAction }: {
  accountEmail: string | null;
  displayName?: string;
  signedIn: boolean;
  passwordEnabled?: boolean;
  version?: string;
  onSignIn: () => void;
  onSignOut: () => void;
  onNavigate: (page: InfoPage) => void;
  onAccountAction: (section: AccountSection) => void;
}) {
  const email = signedIn ? accountEmail : null;
  const name = signedIn ? displayName?.trim() || email || 'Your account' : 'Guest';
  const pill = { minHeight: 48, borderRadius: 24, alignItems: 'center' as const, justifyContent: 'center' as const, paddingHorizontal: 20 };
  const pw = passwordEnabled === undefined ? 'Password' : passwordEnabled ? 'Change password' : 'Set password';
  return (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ flexGrow: 1, width: '100%', maxWidth: 520, alignSelf: 'center', paddingHorizontal: 16, paddingTop: 18, paddingBottom: 28, gap: 16 }}>
      <Text accessibilityRole="header" style={{ fontFamily: F.display, fontSize: 30, letterSpacing: -0.45, color: C.ink, paddingHorizontal: 4 }}>Me</Text>

      <View style={{ padding: 16, borderRadius: 22, backgroundColor: C.white, gap: 14 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
          <View style={{ width: 48, height: 48, borderRadius: 24, backgroundColor: C.mist, alignItems: 'center', justifyContent: 'center' }}>
            <Icon size={24} color={C.deepViolet}>{icons.person}</Icon>
          </View>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text numberOfLines={1} style={{ fontFamily: F.bold, fontSize: 17, color: C.ink }}>{name}</Text>
            <Text numberOfLines={signedIn ? 1 : 3} style={{ fontFamily: F.regular, fontSize: 14, color: C.grey, marginTop: 2 }}>
              {signedIn ? (displayName?.trim() && email ? email : 'Your minutes stay with your account') : 'Sign in to keep your minutes with your account'}
            </Text>
          </View>
        </View>
        {signedIn ? (
          <Pressable accessibilityRole="button" onPress={onSignOut} testID="me-auth" style={[pill, { borderWidth: 1.5, borderColor: C.ink }]}>
            <Text style={{ fontFamily: F.bold, fontSize: 15, color: C.ink }}>Sign out</Text>
          </Pressable>
        ) : (
          <Pressable accessibilityRole="button" onPress={onSignIn} testID="me-auth" style={[pill, { backgroundColor: C.marigold, minHeight: 52 }]}>
            <Text style={{ fontFamily: F.bold, fontSize: 16, color: C.ink }}>Sign in</Text>
          </Pressable>
        )}
      </View>

      {signedIn ? (
        <Group title="Manage account">
          <RowItem first testID="me-account-profile" icon={<Icon>{icons.edit}</Icon>} label="Edit display name" onPress={() => onAccountAction('profile')} />
          <RowItem testID="me-account-email" icon={<Icon>{icons.mail}</Icon>} label="Change email" onPress={() => onAccountAction('email')} />
          <RowItem testID="me-account-password" icon={<Icon>{icons.lock}</Icon>} label={pw} onPress={() => onAccountAction('password')} />
          <RowItem testID="me-account-delete" icon={<Icon color={C.alert}>{icons.trash}</Icon>} label="Delete account" onPress={() => onAccountAction('delete')} />
        </Group>
      ) : null}

      <View style={{ gap: 6 }}>
        <Label>Refer and Earn</Label>
        <View testID="me-referral" accessible accessibilityRole="button" accessibilityState={{ disabled: true }} aria-disabled={true} accessibilityLabel="Refer and Earn, coming soon. Planned: earn five minutes after a friend first buys minutes." style={{ minHeight: 64, padding: 16, borderRadius: 20, backgroundColor: C.white, flexDirection: 'row', alignItems: 'center', gap: 12, opacity: 0.6 }}>
          <Icon>{icons.gift}</Icon>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={{ fontFamily: F.regular, fontSize: 16, color: C.ink }}>Refer and Earn</Text>
            <Text style={{ fontFamily: F.regular, fontSize: 14, color: C.grey, marginTop: 1 }}>Planned: five minutes for you after a friend first buys minutes.</Text>
          </View>
          <View style={{ paddingHorizontal: 10, minHeight: 28, borderRadius: 14, backgroundColor: C.mist, justifyContent: 'center' }}>
            <Text style={{ fontFamily: F.medium, fontSize: 12, color: C.deepViolet }}>Coming soon</Text>
          </View>
        </View>
      </View>

      <Group title="Support">
        <RowItem first testID="me-help" icon={<Icon>{icons.help}</Icon>} label="Help and questions" onPress={() => onNavigate('Help')} />
        <RowItem testID="me-privacy" icon={<Icon>{icons.shield}</Icon>} label="Privacy" onPress={() => onNavigate('Privacy')} />
        <RowItem testID="me-terms" icon={<Icon>{icons.help}</Icon>} label="Terms of use" onPress={() => onNavigate('Terms')} />
      </Group>


      <BuildLabel />
      <TranslationDiagnosticsButton />
    </ScrollView>
  );
}
