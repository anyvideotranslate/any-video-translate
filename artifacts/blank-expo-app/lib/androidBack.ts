export type AndroidBackTarget = 'keyboard' | 'page' | 'home' | 'exit';

export function androidBackTarget(state: {
  keyboardVisible: boolean;
  infoPage: string;
  tab: string;
}): AndroidBackTarget {
  if (state.keyboardVisible) return 'keyboard';
  if (state.tab === 'Me' && state.infoPage !== 'Home') return 'page';
  if (state.tab !== 'Translate') return 'home';
  return 'exit';
}