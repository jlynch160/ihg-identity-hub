import { Link } from 'react-router-dom';
import { ChevronRight20Regular, Key20Regular, LockClosed20Regular, Mail20Regular, Phone20Regular, Shield20Regular } from '@fluentui/react-icons';
import { NAV } from '../App';
import { operationLabel, when, type ActivityEvent, type Me, type Method, type Security } from '../api';
import { Badge, Card, Loading, Notice, Row, Rows, SectionTitle, Unavailable } from '../components/ui';
import { useLoad } from '../session';

const greeting = () => {
  const h = new Date().getHours();
  return h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
};

export const methodIcon = (m: Method) =>
  m.kind === 'passkey' ? <Key20Regular /> : m.kind === 'phone' ? <Phone20Regular /> : m.kind === 'email' ? <Mail20Regular /> : m.kind === 'password' ? <LockClosed20Regular /> : <Shield20Regular />;

/** Suggestions are drawn only from what the directory reports. Nothing here is a score or a guarantee. */
function suggestions(sec: Security) {
  if (!sec.methods.available) return [];
  const kinds = new Set(sec.methods.items.map((m) => m.kind));
  const out: { text: string; to: string }[] = [];
  if (!kinds.has('passkey') && sec.passkeys.canRegister) out.push({ text: 'No passkey is registered. A passkey lets you sign in without a password.', to: '/passkeys' });
  if (!kinds.has('phone') && sec.recovery.canUpdate) out.push({ text: 'No recovery phone is registered. Adding one gives you another way back in.', to: '/recovery' });
  return out;
}

export function Dashboard() {
  const me = useLoad<Me>('/api/me');
  const sec = useLoad<Security>('/api/security');
  const act = useLoad<{ events: ActivityEvent[] }>('/api/activity');

  if (me.error) return <Notice tone="danger">{me.error}</Notice>;
  if (!me.data) return <Loading label="Loading your account" />;
  const m = me.data;
  const first = m.profile.givenName || m.profile.displayName.split(' ')[0] || 'there';
  const orgs = m.governed.organizations.available ? m.governed.organizations.items : [];
  const organisation = [orgs.join(', '), m.governed.organisationId].filter(Boolean).join(' · ');
  const tips = sec.data ? suggestions(sec.data) : [];

  return (
    <div className="space-y-8">
      <section aria-labelledby="welcome" className="overflow-hidden rounded-xl2 bg-navy-900 shadow-lift">
        <div className="grid gap-8 p-6 sm:p-9 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.14em] text-[#d8be8c]">IHG Identity Hub</p>
            <h1 id="welcome" className="mt-3 text-3xl leading-tight text-white sm:text-[2.5rem]">
              {greeting()}, {first}
            </h1>
            <p className="mt-3 font-display text-lg text-white/80">Your Identity. Your Security. Your Control.</p>
          </div>
          <dl className="grid gap-x-6 gap-y-4 border-t border-white/15 pt-6 text-sm sm:grid-cols-2 lg:border-l lg:border-t-0 lg:pl-8 lg:pt-0">
            {(
              [
                ['Name', m.profile.displayName],
                ['Email', m.email],
                ['Account status', m.accountStatus],
                ['Persona', m.governed.persona.label],
                ['Organisation', organisation || 'None'],
                ['Last successful sign-in', when(m.lastSignIn) || 'Not available'],
              ] as [string, string][]
            ).map(([k, v]) => (
              <div key={k} className="min-w-0">
                <dt className="text-xs uppercase tracking-wider text-white/60">{k}</dt>
                <dd className="mt-1 break-words text-white">{v}</dd>
              </div>
            ))}
          </dl>
        </div>
      </section>

      <section aria-labelledby="actions">
        <h2 id="actions" className="mb-4 text-xl text-ink">
          Manage your account
        </h2>
        <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {NAV.slice(1).map(({ to, label, icon: Icon, blurb }) => (
            <li key={to}>
              <Link to={to} className="card group flex h-full flex-col p-5 transition hover:border-gold hover:shadow-lift">
                <span aria-hidden className="flex h-11 w-11 items-center justify-center rounded-xl bg-sunken text-gold-text">
                  <Icon />
                </span>
                <span className="mt-4 flex items-center justify-between gap-2 font-semibold text-ink">
                  {label}
                  <ChevronRight20Regular aria-hidden className="shrink-0 text-muted transition group-hover:translate-x-0.5 group-hover:text-gold-text" />
                </span>
                <span className="mt-1 text-sm leading-relaxed text-muted">{blurb}</span>
              </Link>
            </li>
          ))}
        </ul>
      </section>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card aria-labelledby="overview">
          <SectionTitle id="overview" title="Security overview">
            How you can sign in today, as recorded by the IHG account service.
          </SectionTitle>
          {!sec.data ? (
            sec.error ? <Notice tone="warn">{sec.error}</Notice> : <p className="text-sm text-muted">Loading…</p>
          ) : !sec.data.methods.available ? (
            <Unavailable what="Your sign-in methods" listing={sec.data.methods} />
          ) : (
            <>
              <Rows>
                {sec.data.methods.items.map((x) => (
                  <Row key={x.id} icon={methodIcon(x)} title={x.label} detail={x.detail || undefined} end={<Badge tone="ok">Registered</Badge>} />
                ))}
              </Rows>
              {tips.length > 0 && (
                <div className="mt-4 space-y-3">
                  {tips.map((t) => (
                    <Notice key={t.to} tone="gold" title="Suggestion">
                      {t.text}{' '}
                      <Link to={t.to} className="font-semibold underline underline-offset-2">
                        Set it up
                      </Link>
                    </Notice>
                  ))}
                </div>
              )}
            </>
          )}
        </Card>

        <Card aria-labelledby="recent">
          <SectionTitle
            id="recent"
            title="Recent activity"
            action={
              <Link to="/activity" className="text-sm font-semibold text-gold-text underline underline-offset-2">
                View all
              </Link>
            }
          />
          {!act.data ? (
            act.error ? <Notice tone="warn">{act.error}</Notice> : <p className="text-sm text-muted">Loading…</p>
          ) : act.data.events.length === 0 ? (
            <p className="text-sm text-muted">Nothing yet.</p>
          ) : (
            <Rows>
              {act.data.events.slice(0, 5).map((e) => (
                <Row
                  key={e.id}
                  title={operationLabel(e.operation)}
                  detail={when(e.timestamp)}
                  end={e.outcome === 'success' ? undefined : <Badge tone={e.outcome === 'refused' ? 'warn' : 'danger'}>{e.outcome === 'refused' ? 'Not allowed' : 'Did not complete'}</Badge>}
                />
              ))}
            </Rows>
          )}
        </Card>
      </div>
    </div>
  );
}
