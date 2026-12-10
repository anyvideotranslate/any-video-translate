import { useCallback, useEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';

/** iOS needs the old modal's dismissal before presenting a language/auth/progress modal. */
export function useConfirmFlow(ownerKey: string | null, ownerReady: boolean) {
  const [visible, setVisible] = useState(false);
  const owner = useRef(ownerKey);
  owner.current = ownerReady ? ownerKey : null;
  const afterConfirm = useRef<{ owner: string; action: () => void } | null>(null);
  const afterLanguage = useRef<{ owner: string; action: () => void } | null>(null);
  const returnFromLanguage = useRef<string | null>(null);

  useEffect(() => {
    setVisible(false);
    afterConfirm.current = null;
    afterLanguage.current = null;
    returnFromLanguage.current = null;
  }, [ownerKey, ownerReady]);

  const confirmDismissed = useCallback(() => {
    const pending = afterConfirm.current;
    afterConfirm.current = null;
    if (pending && pending.owner === owner.current) pending.action();
  }, []);
  const languageDismissed = useCallback(() => {
    const pending = afterLanguage.current;
    afterLanguage.current = null;
    if (pending && pending.owner === owner.current) pending.action();
  }, []);
  const open = useCallback(() => {
    if (owner.current) setVisible(true);
  }, []);
  const close = useCallback(() => {
    afterConfirm.current = null;
    setVisible(false);
  }, []);
  const closeThen = useCallback((action: () => void) => {
    if (!owner.current) return;
    afterConfirm.current = { owner: owner.current, action };
    setVisible(false);
    if (Platform.OS !== 'ios') confirmDismissed();
  }, [confirmDismissed]);
  const openLanguage = useCallback((showLanguage: () => void) => {
    returnFromLanguage.current = owner.current;
    closeThen(showLanguage);
  }, [closeThen]);
  const closeLanguage = useCallback((hideLanguage: () => void) => {
    hideLanguage();
    const returnOwner = returnFromLanguage.current;
    returnFromLanguage.current = null;
    if (!returnOwner || returnOwner !== owner.current) return;
    afterLanguage.current = { owner: returnOwner, action: () => setVisible(true) };
    if (Platform.OS !== 'ios') languageDismissed();
  }, [languageDismissed]);

  return { visible, open, close, closeThen, openLanguage, closeLanguage, confirmDismissed, languageDismissed };
}