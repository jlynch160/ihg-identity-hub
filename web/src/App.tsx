import { useEffect, useRef, useState } from 'react';
import { NavLink, Navigate, Route, Routes, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import {
  Delete24Regular,
  History24Regular,
  Home24Regular,
  Key24Regular,
  LockClosed24Regular,
  Navigation24Regular,
  Person24Regular,
  Phone24Regular,
  QuestionCircle24Regular,
  Shield24Regular,
  SignOut20Regular,
  WeatherMoon20Regular,
  WeatherSunny20Regular,
} from '@fluentui/react-icons';
import { AUTH, api } from './api';
import { Button, Dialog, Loading, Notice } from './components/ui';
import { Activity } from './pages/Activity';
import { Dashboard } from './pages/Dashboard';
import { DeleteAccount } from './pages/DeleteAccount';
import { Help, HELP_TOPICS } from './pages/Help';
import { Privacy } from './pages/Privacy';
import { Profile } from './pages/Profile';
import { Recovery } from './pages/Recovery';
import { Security } from './pages/Security';
import { SessionProvider, useSession } from './session';

export const NAV = [
  { to: '/', label: 'Dashboard', icon: Home24Regular, blurb: '' },
  { to: '/profile', label: 'Manage My Profile', icon: Person24Regular, blurb: 'Your name, language and contact details.' },
  { to: '/security', label: 'Security & Password', icon: LockClosed24Regular, blurb: 'Change your password or sign-in email.' },
  { to: '/passkeys', label: 'Passkeys & Authentication', icon: Key24Regular, blurb: 'Sign in with your fingerprint, face or device PIN.' },
  { to: '/recovery', label: 'Recovery Methods', icon: Phone24Regular, blurb: 'How you get back in if you are locked out.' },
  { to: '/privacy', label: 'Privacy & Consent', icon: Shield24Regular, blurb: 'Connected applications and what you have agreed to.' },
  { to: '/activity', label: 'Account Activity', icon: History24Regular, blurb: 'Every change made through this portal.' },
  { to: '/delete-account', label: 'Account Deletion', icon: Delete24Regular, blurb: 'Ask for your account to be removed.' },
];

const SIGNIN_MESSAGES: Record<string, string> = {
  signin_expired: 'That sign-in attempt expired. Please try again.',
  signin_cancelled: 'Sign-in was not completed.',
  signin_failed: 'We could not complete your sign-in. Please try again.',
  account_mismatch: 'A different account was used to confirm your identity, so you have been signed out.',
};

function useTheme() {
  const [dark, setDark] = useState(() => document.documentElement.classList.contains('dark'));
  const toggle = () => {
    const next = !dark;
    document.documentElement.classList.toggle('dark', next);
    localStorage.setItem('ihg-theme', next ? 'dark' : 'light');
    setDark(next);
  };
  return { dark, toggle };
}

function ThemeButton({ onNavy }: { onNavy?: boolean }) {
  const { dark, toggle } = useTheme();
  return (
    <button
      type="button"
      onClick={toggle}
      aria-pressed={dark}
      aria-label="Dark mode"
      title={dark ? 'Switch to light mode' : 'Switch to dark mode'}
      className={`rounded-lg p-2.5 ${onNavy ? 'text-white/80 hover:bg-white/10' : 'text-muted hover:bg-sunken'}`}
    >
      {dark ? <WeatherSunny20Regular aria-hidden /> : <WeatherMoon20Regular aria-hidden />}
    </button>
  );
}

function Brand() {
  return (
    <div>
      <img src="/brand/ihg-banner-white.svg" alt="IHG Hotels &amp; Resorts" className="h-9 w-auto" />
      <p className="mt-4 font-display text-xl text-white">Identity Hub</p>
      <p className="mt-1 text-xs leading-relaxed text-white/70">Your Identity. Your Security. Your Control.</p>
    </div>
  );
}

function NavList({ onNavigate }: { onNavigate?: () => void }) {
  return (
    <ul className="space-y-1">
      {NAV.map(({ to, label, icon: Icon }) => (
        <li key={to}>
          <NavLink
            to={to}
            end={to === '/'}
            onClick={onNavigate}
            className={({ isActive }) =>
              `flex items-center gap-3 rounded-xl border-l-2 px-3 py-2.5 text-sm transition ${
                isActive ? 'border-gold bg-white/10 font-semibold text-white' : 'border-transparent text-white/75 hover:bg-white/5 hover:text-white'
              }`
            }
          >
            <Icon aria-hidden className="shrink-0" />
            {label}
          </NavLink>
        </li>
      ))}
    </ul>
  );
}

function DemoBanner() {
  const { session } = useSession();
  if (session.mode !== 'demo') return null;
  return (
    <p className="border-b border-gold/40 bg-gold/15 px-4 py-1.5 text-center text-xs font-medium text-ink">
      Demonstration. The people and data shown are samples and no live IHG directory is connected.
    </p>
  );
}

function Shell() {
  const { session, reload, fail } = useSession();
  const location = useLocation();
  const [menu, setMenu] = useState(false);
  const [help, setHelp] = useState(false);
  const navigate = useNavigate();
  const firstRender = useRef(true);

  useEffect(() => {
    // Move focus to the page content after a navigation, but not on first load, so the skip link stays first.
    if (firstRender.current) firstRender.current = false;
    else document.getElementById('main')?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
    const page = NAV.find((n) => n.to === location.pathname)?.label || 'Help';
    document.title = `${page} · IHG Identity Hub`;
  }, [location.pathname]);

  const signOut = async () => {
    try {
      const { redirect } = await api<{ redirect: string }>('POST', AUTH + '/logout');
      if (redirect && redirect !== '/') window.location.assign(redirect);
      else {
        // Leave the signed-in pages first, so none of them asks for data with a session that has ended.
        await reload();
        navigate('/', { replace: true });
      }
    } catch (e) {
      fail(e);
    }
  };

  const topic = HELP_TOPICS[location.pathname] || HELP_TOPICS['/'];

  return (
    <div className="min-h-dvh lg:pl-72">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-lg focus:bg-surface focus:px-4 focus:py-2 focus:text-ink focus:shadow-lift">
        Skip to main content
      </a>

      <aside className="fixed inset-y-0 left-0 hidden w-72 flex-col bg-navy-900 px-5 py-7 lg:flex">
        <Brand />
        <div className="my-6 h-px bg-gold/40" />
        <nav aria-label="Main" className="flex-1 overflow-y-auto">
          <NavList />
        </nav>
        <NavLink to="/help" className={({ isActive }) => `mt-4 flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm ${isActive ? 'bg-white/10 text-white' : 'text-white/75 hover:bg-white/5 hover:text-white'}`}>
          <QuestionCircle24Regular aria-hidden /> Help &amp; FAQ
        </NavLink>
      </aside>

      <div className="flex min-h-dvh flex-col">
        <DemoBanner />
        <div className="flex items-center justify-between gap-3 bg-navy-900 px-4 py-3 lg:hidden">
          <img src="/brand/ihg-banner-white.svg" alt="IHG Hotels &amp; Resorts" className="h-7 w-auto" />
          <span className="font-display text-base text-white">Identity Hub</span>
          <button type="button" onClick={() => setMenu(true)} aria-label="Open menu" className="rounded-lg p-2 text-white hover:bg-white/10">
            <Navigation24Regular aria-hidden />
          </button>
        </div>

        <div className="flex items-center justify-end gap-1 border-b border-line bg-surface/70 px-4 py-2 sm:px-8">
          <p className="mr-auto min-w-0 truncate text-sm text-muted">
            Signed in as <span className="font-medium text-ink">{session.user?.name || session.user?.email}</span>
          </p>
          <button type="button" onClick={() => setHelp(true)} className="rounded-lg px-3 py-2 text-sm font-medium text-ink hover:bg-sunken">
            Help
          </button>
          <ThemeButton />
          <button type="button" onClick={signOut} className="inline-flex items-center gap-2 whitespace-nowrap rounded-lg px-3 py-2 text-sm font-medium text-ink hover:bg-sunken">
            <SignOut20Regular aria-hidden /> Sign out
          </button>
        </div>

        <main id="main" tabIndex={-1} className="mx-auto w-full max-w-5xl flex-1 px-4 py-8 outline-none sm:px-8 sm:py-10">
          <Routes>
            <Route path="/" element={<Dashboard />} />
            <Route path="/profile" element={<Profile />} />
            <Route path="/security" element={<Security view="password" />} />
            <Route path="/passkeys" element={<Security view="passkeys" />} />
            <Route path="/recovery" element={<Recovery />} />
            <Route path="/privacy" element={<Privacy />} />
            <Route path="/activity" element={<Activity />} />
            <Route path="/delete-account" element={<DeleteAccount />} />
            <Route path="/help" element={<Help />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </main>

        <footer className="border-t border-line px-4 py-5 text-xs text-muted sm:px-8">
          <div className="mx-auto flex max-w-5xl flex-wrap gap-x-6 gap-y-2">
            {session.content.privacyLinks.map((l) => (
              <a key={l.url} href={l.url} target="_blank" rel="noreferrer" className="underline-offset-2 hover:underline">
                {l.label}
              </a>
            ))}
            <a href={session.content.support.url} target="_blank" rel="noreferrer" className="underline-offset-2 hover:underline">
              {session.content.support.label}
            </a>
          </div>
        </footer>
      </div>

      <Dialog open={menu} title="Menu" onClose={() => setMenu(false)} side>
        <nav aria-label="Main" className="-mx-2 rounded-2xl bg-navy-900 p-3">
          <NavList onNavigate={() => setMenu(false)} />
          <NavLink to="/help" onClick={() => setMenu(false)} className="mt-1 flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm text-white/75 hover:bg-white/5 hover:text-white">
            <QuestionCircle24Regular aria-hidden /> Help &amp; FAQ
          </NavLink>
        </nav>
      </Dialog>

      <Dialog open={help} title={topic.title} onClose={() => setHelp(false)} side>
        <div className="space-y-4 text-[0.95rem] leading-relaxed text-ink">
          {topic.points.map((p) => (
            <p key={p}>{p}</p>
          ))}
          <div className="border-t border-line pt-4">
            <NavLink to="/help" onClick={() => setHelp(false)} className="font-semibold text-gold-text underline underline-offset-2">
              See all questions and answers
            </NavLink>
            <p className="mt-3 text-sm text-muted">
              Still need help?{' '}
              <a href={session.content.support.url} target="_blank" rel="noreferrer" className="font-medium text-ink underline underline-offset-2">
                Contact {session.content.support.label}
              </a>
            </p>
          </div>
        </div>
      </Dialog>
    </div>
  );
}

function Landing() {
  const { session, reload, fail } = useSession();
  const [params] = useSearchParams();
  const [busy, setBusy] = useState('');
  const navigate = useNavigate();
  const problem = SIGNIN_MESSAGES[params.get('signin') || ''];

  const demoSignIn = async (oid: string) => {
    setBusy(oid);
    try {
      await api('POST', AUTH + '/demo/login', { oid });
      navigate('/', { replace: true });
      await reload();
    } catch (e) {
      fail(e);
    } finally {
      setBusy('');
    }
  };

  return (
    <div className="flex min-h-dvh flex-col">
      <DemoBanner />
      <div className="grid flex-1 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
        <div className="flex flex-col justify-between bg-navy-900 px-8 py-10 sm:px-14 sm:py-14">
          <img src="/brand/ihg-banner-white.svg" alt="IHG Hotels &amp; Resorts" className="h-10 w-auto self-start" />
          <div className="my-12">
            <div className="mb-6 h-px w-16 bg-gold" />
            <h1 className="text-4xl leading-tight text-white sm:text-5xl">IHG Identity Hub</h1>
            <p className="mt-4 font-display text-xl text-white/85">Your Identity. Your Security. Your Control.</p>
            <p className="mt-6 max-w-md text-[0.95rem] leading-relaxed text-white/70">
              One place to keep your details up to date, manage how you sign in, review what you have agreed to and see every change made to your account.
            </p>
          </div>
          <div className="flex justify-end">
            <ThemeButton onNavy />
          </div>
        </div>

        <main className="flex items-center justify-center px-6 py-12 sm:px-12">
          <div className="w-full max-w-md">
            <p className="eyebrow mb-2">Welcome</p>
            <h2 className="text-3xl text-ink">Sign in to your account</h2>
            {problem && (
              <div className="mt-5">
                <Notice tone="warn">{problem}</Notice>
              </div>
            )}
            {session.mode === 'demo' ? (
              <>
                <p className="mt-3 text-[0.95rem] leading-relaxed text-muted">Choose a sample customer to see the portal as that persona.</p>
                <ul className="mt-6 space-y-3">
                  {session.demoPeople?.map((p) => (
                    <li key={p.oid}>
                      <button
                        type="button"
                        disabled={!!busy}
                        onClick={() => demoSignIn(p.oid)}
                        className="card flex w-full items-center justify-between gap-4 px-5 py-4 text-left transition hover:border-gold hover:shadow-lift disabled:opacity-60"
                      >
                        <span>
                          <span className="block font-semibold text-ink">{p.name}</span>
                          <span className="block text-sm text-muted">{p.persona}</span>
                        </span>
                        <span aria-hidden className="text-sm font-semibold text-gold-text">
                          {busy === p.oid ? 'Signing in…' : 'Sign in'}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <>
                <p className="mt-3 text-[0.95rem] leading-relaxed text-muted">Use the email address and password, or passkey, for your IHG account.</p>
                <Button className="mt-7 w-full" onClick={() => window.location.assign(AUTH + '/login?return=' + encodeURIComponent(window.location.pathname))}>
                  Sign in
                </Button>
              </>
            )}
            <p className="mt-8 text-sm text-muted">
              Need help?{' '}
              <a href={session.content.support.url} target="_blank" rel="noreferrer" className="font-medium text-ink underline underline-offset-2">
                Contact {session.content.support.label}
              </a>
            </p>
          </div>
        </main>
      </div>
    </div>
  );
}

function Gate() {
  const { session } = useSession();
  return session.authenticated ? <Shell /> : <Landing />;
}

export function App() {
  return (
    <SessionProvider
      fallback={
        <div className="mx-auto max-w-md p-10">
          <Loading />
        </div>
      }
    >
      <Gate />
    </SessionProvider>
  );
}
