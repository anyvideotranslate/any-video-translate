import { useMemo } from 'react';
import { Modal, Platform, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { KeyboardAvoidingView } from 'react-native-keyboard-controller';
import Svg, { Circle, Path } from 'react-native-svg';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { C, F, scriptFont } from '@/constants/translationStyles';
import type { Language } from '@/languages';
import { groupLanguages } from '@/lib/languageGroups';
import { filterLanguages } from '@/lib/languageSearch';

function split(language: Language) {
  const m = language.name.match(/^(.+?) \((.+)\)$/);
  const isEnglish = language.native === 'English';
  if (isEnglish) return { title: language.native, detail: m?.[2] ?? '' };
  return { title: language.name, detail: language.native };
}

function Label({ children }: { children: string }) {
  return <Text style={{ fontFamily: F.medium, fontSize: 12, letterSpacing: 0.96, color: C.grey, marginTop: 18, marginBottom: 4 }}>{children}</Text>;
}

export function LanguageSheet({ visible, selectedCode, languages, recentLanguages, recentError, search, onSearchChange, onChoose, onClose, onDismiss, showSubtitlesOnly, title = 'Translate into' }: {
  title?: string;
  showSubtitlesOnly?: boolean;
  visible: boolean;
  selectedCode: string;
  languages: readonly Language[];
  recentLanguages: readonly Language[];
  recentError?: string | null;
  search: string;
  onSearchChange: (value: string) => void;
  onChoose: (language: Language) => void;
  onClose: () => void;
  onDismiss?: () => void;
}) {
  const insets = useSafeAreaInsets();
  const q = search.trim().toLowerCase();
  const filtered = useMemo(() => filterLanguages(languages, q), [languages, q]);
  const groups = useMemo(() => groupLanguages(filtered), [filtered]);

  const row = (l: Language) => {
    const on = l.code === selectedCode;
    const { title, detail } = split(l);
    return (
      <Pressable
        key={l.code}
        testID={`language-${l.code}`}
        accessibilityRole="radio"
        accessibilityState={{ checked: on }}
        aria-checked={on}
        accessibilityLabel={`${l.name}, ${l.native}${showSubtitlesOnly && l.voiceAvailable === false ? ', Subtitles only' : ''}`}
        onPress={() => onChoose(l)}
        style={{ minHeight: 56, paddingVertical: 6, paddingHorizontal: 4, borderBottomWidth: 1, borderBottomColor: C.line, flexDirection: 'row', alignItems: 'center', gap: 12 }}
      >
        <View style={{ flex: 1, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 10 }}>
          <Text style={{ fontFamily: F.bold, fontSize: 19, color: C.ink }}>{title}</Text>
          {!!detail && <Text style={{ fontFamily: scriptFont(l.code), fontSize: 14, color: C.grey }}>{detail}</Text>}
          {showSubtitlesOnly && l.voiceAvailable === false && <Text style={{ fontFamily: F.regular, fontSize: 14, color: '#9C8B7A' }}>(Subtitles only)</Text>}
        </View>
        <View style={{ width: 24, height: 24, borderRadius: 12, borderWidth: 2, borderColor: on ? C.ink : '#CFC5B8', alignItems: 'center', justifyContent: 'center' }}>
          {on && <View style={{ width: 12, height: 12, borderRadius: 6, backgroundColor: C.marigold, borderWidth: 1, borderColor: C.ink }} />}
        </View>
      </Pressable>
    );
  };

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="fullScreen" onRequestClose={onClose} onDismiss={onDismiss} statusBarTranslucent navigationBarTranslucent>
      <View
        testID="language-sheet"
        accessibilityViewIsModal
        role="dialog"
        aria-modal
        style={{ flex: 1, backgroundColor: C.paper, paddingTop: insets.top + 8 }}
      >
        {/* Header + search stay pinned; only the list below reacts to the keyboard. */}
        <View style={{ width: '100%', maxWidth: 560, alignSelf: 'center', paddingHorizontal: 20, paddingBottom: 8, borderBottomWidth: 1, borderBottomColor: C.line }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
            <Text accessibilityRole="header" testID="language-sheet-title" style={{ fontFamily: F.display, fontSize: 26, letterSpacing: -0.4, color: C.ink, flex: 1 }}>{title}</Text>
            <Pressable accessibilityRole="button" accessibilityLabel="Close language chooser" onPress={onClose} hitSlop={4} style={{ width: 48, height: 48, marginRight: -12, alignItems: 'center', justifyContent: 'center' }}>
              <Svg width={22} height={22} viewBox="0 0 24 24"><Path d="M6 6l12 12M18 6L6 18" stroke={C.ink} strokeWidth={2} strokeLinecap="round" /></Svg>
            </Pressable>
          </View>
          <View style={{ marginTop: 6, height: 50, paddingHorizontal: 16, borderRadius: 25, backgroundColor: C.white, borderWidth: 1, borderColor: C.line, flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <Svg width={20} height={20} viewBox="0 0 24 24"><Circle cx={11} cy={11} r={6.5} stroke={C.grey} strokeWidth={1.8} fill="none" /><Path d="M16 16l4 4" stroke={C.grey} strokeWidth={1.8} strokeLinecap="round" /></Svg>
            <TextInput
              accessibilityLabel="Search languages"
              testID="language-search"
              value={search}
              onChangeText={onSearchChange}
              placeholder="Search name, script or region"
              placeholderTextColor={C.grey}
              autoFocus={false}
              autoCorrect={false}
              autoCapitalize="none"
              returnKeyType="search"
              style={{ flex: 1, height: 48, fontFamily: F.regular, fontSize: 16, color: C.ink }}
            />
            {!!search && (
              <Pressable accessibilityRole="button" accessibilityLabel="Clear search" testID="language-search-clear" onPress={() => onSearchChange('')} hitSlop={8} style={{ width: 32, height: 32, alignItems: 'center', justifyContent: 'center' }}>
                <Svg width={16} height={16} viewBox="0 0 24 24"><Path d="M6 6l12 12M18 6L6 18" stroke={C.grey} strokeWidth={2.2} strokeLinecap="round" /></Svg>
              </Pressable>
            )}
          </View>
        </View>
        <KeyboardAvoidingView behavior={Platform.OS === 'web' ? undefined : 'padding'} style={{ flex: 1 }}>
          <ScrollView testID="language-results" style={{ flex: 1 }} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" contentContainerStyle={{ width: '100%', maxWidth: 560, alignSelf: 'center', paddingHorizontal: 20, paddingBottom: Math.max(insets.bottom, 12) + 24 }} showsVerticalScrollIndicator={false}>
            {!q && (
              <View>
                <Label>RECENT</Label>
                {recentLanguages.length > 0 ? (
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                    {recentLanguages.map((l) => {
                      const on = l.code === selectedCode;
                      const { title, detail } = split(l);
                      return (
                        <Pressable
                          key={l.code}
                          testID={`recent-language-${l.code}`}
                          accessibilityRole="button"
                          accessibilityState={{ selected: on }}
                          aria-pressed={on}
                          accessibilityLabel={`Recent: ${l.name}`}
                          onPress={() => onChoose(l)}
                          style={{ minHeight: 48, maxWidth: '100%', paddingHorizontal: 16, borderRadius: 24, justifyContent: 'center', backgroundColor: on ? C.mist : C.white, borderWidth: on ? 1.5 : 1, borderColor: on ? C.marigold : C.line }}
                        >
                          <Text style={{ fontFamily: F.bold, fontSize: 16, color: C.ink }}>{title}{detail ? <Text style={{ fontFamily: scriptFont(l.code), fontSize: 13, color: C.grey }}>{`  ${detail}`}</Text> : null}</Text>
                        </Pressable>
                      );
                    })}
                  </View>
                ) : (
                  <Text style={{ fontFamily: F.regular, fontSize: 14, color: C.grey }}>{recentError || 'Languages you pick will show up here.'}</Text>
                )}
                {!!recentError && recentLanguages.length > 0 && <Text style={{ marginTop: 6, fontFamily: F.regular, fontSize: 13, color: C.alert }}>{recentError}</Text>}
              </View>
            )}
            {groups.map((group) => (
              (group.languages.length > 0 || !q) && (
                <View key={group.title} testID={`language-group-${group.title.toLowerCase()}`}>
                  <Label>{`${group.title.toUpperCase()} LANGUAGES`}</Label>
                  {group.languages.map(row)}
                  {group.languages.length === 0 && (
                    <Text style={{ fontFamily: F.regular, fontSize: 14, color: C.grey, paddingVertical: 12 }}>
                      {`No ${group.title.toLowerCase()} languages listed yet.`}
                    </Text>
                  )}
                </View>
              )
            ))}
            {filtered.length === 0 && (
              <View style={{ paddingVertical: 40, alignItems: 'center', gap: 6 }}>
                <Text style={{ fontFamily: F.bold, fontSize: 17, color: C.ink }}>No language found</Text>
                <Text style={{ fontFamily: F.regular, fontSize: 14, color: C.grey, textAlign: 'center' }}>Try the English name, like Tamil, or write it in its own script.</Text>
              </View>
            )}
          </ScrollView>
        </KeyboardAvoidingView>
      </View>
    </Modal>
  );
}
