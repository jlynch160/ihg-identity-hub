import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { CheckmarkCircle20Regular, ErrorCircle20Regular } from '@fluentui/react-icons';
import { AUTH, ApiError, api, setCsrf, type SessionInfo } from './api';
import { Button, Dialog } from './components/ui';

interface Toast {
  id: number;
  kind: 'ok' | 'error';
  text: string;
}

interface Ctx {
  session: SessionInfo;
  reload: () => Promise<SessionInfo>;
  toast: (text: string, kind?: Toast['kind']) => void;
  /** Runs the action if the last sign-in is recent enough; otherwise asks the customer to confirm it is them first. */
  withFreshSignIn: (action: () => void | Promise<void>) => void;
  /** Turns an API failure into the right thing on screen. Returns field errors, if any. */
  fail: (e: unknown, retry?: () => void | Promise<void>) => Record<string, string>;
}

const SessionContext = createContext<Ctx | null>(null);
export const useSession = () => useContext(SessionContext)!;

export function SessionProvider({ children, fallback }: { children: ReactNode; fallback: ReactNode }) {
  const [session, setSession] = useState<SessionInfo | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [stepUp, setStepUp] = useState<{ action?: () => void | Promise<void> } | null>(null);
  const [busy, setBusy] = useState(false);
  const seq = useRef(0);

  const reload = useCallback(async () => {
    const s = await api<SessionInfo>('GET', '/api/session');
    setCsrf(s.csrfToken || '');
    setSession(s);
    return s;
  }, []);

  useEffect(() => {
    reload().catch(() => setSession({ authenticated: false, mode: 'entra', freshWindowSeconds: 900, content: { support: { label: 'Support', url: '#' }, privacyLinks: [], faq: [] } }));
  }, [reload]);

  const toast = useCallback((text: string, kind: Toast['kind'] = 'ok') => {
    const id = ++seq.current;
    setToasts((t) => [...t, { id, kind, text }]);
    window.setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === 'error' ? 9000 : 6000);
  }, []);

  const withFreshSignIn = useCallback(
    (action: () => void | Promise<void>) => {
      const f = session?.fresh;
      if (f?.isFresh && f.expiresAt && f.expiresAt - Date.now() > 5000) void action();
      else setStepUp({ action });
    },
    [session],
  );

  const fail = useCallback(
    (e: unknown, retry?: () => void | Promise<void>) => {
      if (e instanceof ApiError) {
        if (e.code === 'fresh_auth_required') {
          setStepUp({ action: retry });
          return {};
        }
        if (e.code === 'not_signed_in') {
          void reload();
          return {};
        }
        toast(e.message, 'error');
        return (e.body.fields as Record<string, string>) || {};
      }
      toast('Something went wrong. Please try again.', 'error');
      return {};
    },
    [reload, toast],
  );

  const confirmIdentity = async () => {
    if (session?.mode !== 'demo') {
      window.location.assign(AUTH + '/stepup?return=' + encodeURIComponent(window.location.pathname));
      return;
    }
    setBusy(true);
    try {
      await api('POST', AUTH + '/demo/stepup');
      await reload();
      const action = stepUp?.action;
      setStepUp(null);
      if (action) await action();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  if (!session) return <>{fallback}</>;
  const minutes = Math.round(session.freshWindowSeconds / 60);

  return (
    <SessionContext.Provider value={{ session, reload, toast, withFreshSignIn, fail }}>
      {children}

      <Dialog open={!!stepUp} title="Confirm it's you" onClose={() => setStepUp(null)}>
        <p className="text-[0.95rem] leading-relaxed text-ink">
          To protect your account, this change needs a sign-in from the last {minutes} minutes. Sign in again to continue.
        </p>
        {session.mode === 'demo' ? (
          <p className="mt-3 text-sm text-muted">Demonstration: in the live service you would be taken to the IHG sign-in page. Here, the button below stands in for that.</p>
        ) : (
          <p className="mt-3 text-sm text-muted">You will be taken to the IHG sign-in page and brought back here. Then choose the action again.</p>
        )}
        <div className="mt-6 flex flex-wrap justify-end gap-3">
          <Button variant="secondary" onClick={() => setStepUp(null)}>
            Not now
          </Button>
          <Button onClick={confirmIdentity} busy={busy}>
            {session.mode === 'demo' ? 'Confirm and continue' : 'Sign in again'}
          </Button>
        </div>
      </Dialog>

      <div aria-live="polite" aria-atomic="false" className="pointer-events-none fixed inset-x-0 bottom-0 z-50 flex flex-col items-center gap-2 p-4 sm:items-end sm:p-6">
        {toasts.map((t) => (
          <div
            key={t.id}
            role={t.kind === 'error' ? 'alert' : 'status'}
            className="pointer-events-auto flex w-full max-w-sm items-start gap-3 rounded-xl border border-line bg-surface px-4 py-3 text-sm text-ink shadow-lift"
          >
            {t.kind === 'error' ? <ErrorCircle20Regular aria-hidden className="mt-0.5 shrink-0 text-danger" /> : <CheckmarkCircle20Regular aria-hidden className="mt-0.5 shrink-0 text-ok" />}
            <span>{t.text}</span>
          </div>
        ))}
      </div>
    </SessionContext.Provider>
  );
}

/** Loads one API resource and exposes a way to refresh it. */
export function useLoad<T>(url: string) {
  const { fail } = useSession();
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setData(await api<T>('GET', url));
      setError(null);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'not_signed_in') fail(e);
      setError(e instanceof ApiError ? e.message : 'This could not be loaded.');
    }
  }, [url, fail]);
  useEffect(() => {
    void load();
  }, [load]);
  return { data, error, reload: load };
}
