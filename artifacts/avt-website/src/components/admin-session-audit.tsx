import { useEffect, useRef } from 'react';
import { useAuth, useUser } from '@clerk/react';

/** No UI or navigation link: record the owner's website sign-in server-side. */
export function AdminSessionAudit() {
  const { isLoaded, isSignedIn, sessionId, getToken } = useAuth();
  const { user } = useUser();
  const recorded = useRef<string | null>(null);
  const email = user?.primaryEmailAddress;
  useEffect(() => {
    if (!isLoaded || !isSignedIn || !sessionId ||
        email?.emailAddress.toLowerCase() !== 'admin@anyvideotranslate.com' ||
        email.verification.status !== 'verified' || recorded.current === sessionId) return;
    const currentSession = sessionId;
    let stopped = false;
    let retry: ReturnType<typeof setTimeout>;
    async function record() {
      try {
        const token = await getToken();
        if (!token || stopped) return;
        const response = await fetch('/api/admin/sign-in', {
          credentials: 'include',
          method: 'POST', headers: { Authorization: `Bearer ${token}` },
        });
        if (!response.ok) throw new Error('Admin sign-in audit could not be saved.');
        if (!stopped) recorded.current = currentSession;
      } catch {
        if (!stopped) retry = setTimeout(record, 5000);
      }
    }
    void record();
    return () => { stopped = true; clearTimeout(retry); };
  }, [isLoaded, isSignedIn, sessionId, getToken, email?.emailAddress, email?.verification.status]);
  return null;
}
