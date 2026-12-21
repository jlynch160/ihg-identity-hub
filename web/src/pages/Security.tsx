import { useEffect, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, when, type Me, type Method, type Security as Sec } from '../api';
import { Badge, Button, Card, Dialog, Field, Loading, Notice, PageHeader, Row, Rows, SectionTitle, Unavailable } from '../components/ui';
import { useLoad, useSession } from '../session';
import { methodIcon } from './Dashboard';

function Freshness() {
  const { session, withFreshSignIn, toast } = useSession();
  const [, tick] = useState(0);
  useEffect(() => {
    const t = window.setInterval(() => tick((n) => n + 1), 20000);
    return () => window.clearInterval(t);
  }, []);
  const until = session.fresh?.expiresAt && session.fresh.expiresAt > Date.now() ? session.fresh.expiresAt : null;
  const minutes = Math.round(session.freshWindowSeconds / 60);
  return (
    <Card aria-labelledby="protection">
      <SectionTitle id="protection" title="Sign-in protection">
        Changes to your password, passkeys, recovery details and email address need a sign-in from the last {minutes} minutes. The check is made by IHG's servers, not by this page.
      </SectionTitle>
      {until ? (
        <Notice tone="ok">
          Your identity is confirmed. You can make protected changes until {new Intl.DateTimeFormat(undefined, { timeStyle: 'short' }).format(until)}.
        </Notice>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-muted">You will be asked to sign in again before a protected change.</p>
          <Button variant="secondary" onClick={() => withFreshSignIn(() => toast('Your identity is confirmed.'))}>
            Confirm now
          </Button>
        </div>
      )}
    </Card>
  );
}

function Password({ sec }: { sec: Sec }) {
  const { session, toast, fail } = useSession();
  const [busy, setBusy] = useState(false);
  const has = sec.methods.available ? sec.methods.items.find((m) => m.kind === 'password') : undefined;
  const start = async () => {
    setBusy(true);
    try {
      const r = await api<{ redirect?: string; demo?: boolean }>('POST', '/api/security/password-reset');
      if (r.redirect) window.location.assign(r.redirect);
      else toast('Demonstration: in the live service you would now be on the IHG sign-in page to set a new password.');
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card aria-labelledby="password">
      <SectionTitle id="password" title="Password">
        Passwords are changed on the IHG sign-in page, never in this portal, so your new password is only ever typed in one place.
      </SectionTitle>
      {sec.methods.available && (
        <p className="mb-4 text-sm text-ink">
          {has ? (
            <>
              <Badge tone="ok">Password set</Badge>
              {has.createdAt && <span className="ml-2 text-muted">Last changed {when(has.createdAt, 'date')}</span>}
            </>
          ) : (
            <Badge>No password on this account</Badge>
          )}
        </p>
      )}
      <ol className="mb-5 list-decimal space-y-1.5 pl-5 text-sm leading-relaxed text-muted">
        <li>Choose Change password below.</li>
        <li>{sec.password.via === 'page' ? 'Follow the steps on the IHG password page.' : 'On the IHG sign-in page, choose "Forgot password?" and confirm the code sent to your email.'}</li>
        <li>Set your new password. You are then brought back here.</li>
      </ol>
      {sec.password.canReset ? (
        <Button onClick={start} busy={busy}>
          Change password
        </Button>
      ) : (
        <Notice>Your account type cannot change its password here.</Notice>
      )}
      {session.mode === 'demo' && <p className="mt-3 text-xs text-muted">Demonstration: no sign-in page is connected, so this records the request only.</p>}
    </Card>
  );
}

function EmailChange({ sec, email, onDone }: { sec: Sec; email: string; onDone: () => void }) {
  const { session, toast, fail, withFreshSignIn, reload } = useSession();
  const [open, setOpen] = useState(false);
  const [stage, setStage] = useState<'address' | 'code'>('address');
  const [address, setAddress] = useState('');
  const [code, setCode] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [hint, setHint] = useState('');

  const begin = () =>
    withFreshSignIn(() => {
      setStage('address');
      setAddress('');
      setCode('');
      setErrors({});
      setHint('');
      setOpen(true);
    });

  const send = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErrors({});
    try {
      await api('POST', '/api/email-change/start', { email: address });
      setStage('code');
      if (session.mode === 'demo') {
        const box = await api<{ message: { text: string } | null }>('GET', '/api/demo/mailbox');
        setHint(box.message?.text || '');
      }
    } catch (err) {
      setErrors(fail(err));
    } finally {
      setBusy(false);
    }
  };

  const confirm = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErrors({});
    try {
      await api('POST', '/api/email-change/confirm', { code });
      setOpen(false);
      await reload();
      onDone();
      toast('Your email address has been changed. We have also sent a notice to your previous address.');
    } catch (err) {
      const f = fail(err);
      setErrors({ code: 'Check the code and try again.', ...f });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card aria-labelledby="email">
      <SectionTitle id="email" title="Sign-in email address">
        This is the address you sign in with and where IHG sends security notices.
      </SectionTitle>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="break-all font-medium text-ink">{email}</p>
        {sec.emailChange.canChange ? (
          <Button variant="secondary" onClick={begin}>
            Change email address
          </Button>
        ) : (
          <Badge>Cannot be changed here</Badge>
        )}
      </div>

      <Dialog open={open} title="Change email address" onClose={() => setOpen(false)}>
        {stage === 'address' ? (
          <form onSubmit={send} noValidate className="space-y-5">
            <p className="text-sm leading-relaxed text-muted">We will send a 6-digit code to the new address to check that it is yours. Nothing changes until you enter that code.</p>
            <Field label="New email address" type="email" autoComplete="email" value={address} onChange={(e) => setAddress(e.target.value)} error={errors.email} required />
            <div className="flex justify-end gap-3">
              <Button variant="secondary" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" busy={busy} disabled={!address}>
                Send code
              </Button>
            </div>
          </form>
        ) : (
          <form onSubmit={confirm} noValidate className="space-y-5">
            <p className="text-sm leading-relaxed text-muted">
              Enter the code we sent to <span className="font-medium text-ink">{address}</span>. It expires in 10 minutes.
            </p>
            {hint && <Notice tone="gold" title="Demonstration mailbox">{hint}</Notice>}
            <Field label="6-digit code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} error={errors.code} required />
            <div className="flex justify-end gap-3">
              <Button variant="secondary" onClick={() => setStage('address')}>
                Back
              </Button>
              <Button type="submit" busy={busy} disabled={code.length !== 6}>
                Confirm change
              </Button>
            </div>
          </form>
        )}
      </Dialog>
    </Card>
  );
}

function Passkeys({ sec, onChange }: { sec: Sec; onChange: () => void }) {
  const { session, toast, fail, withFreshSignIn } = useSession();
  const [removing, setRemoving] = useState<Method | null>(null);
  const [busy, setBusy] = useState(false);
  const keys = sec.methods.items.filter((m) => m.kind === 'passkey');

  const add = () =>
    withFreshSignIn(async () => {
      try {
        const r = await api<{ redirect?: string }>('POST', '/api/security/passkeys/register');
        if (r.redirect) window.location.assign(r.redirect);
        else {
          onChange();
          toast('Demonstration: a sample passkey was added. In the live service your device would ask for your fingerprint, face or PIN.');
        }
      } catch (e) {
        fail(e, add);
      }
    });

  const remove = async () => {
    if (!removing) return;
    setBusy(true);
    try {
      await api('DELETE', '/api/security/passkeys/' + encodeURIComponent(removing.id));
      setRemoving(null);
      onChange();
      toast('The passkey has been removed. We have sent a notice to your email address.');
    } catch (e) {
      setRemoving(null);
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card aria-labelledby="passkeys">
      <SectionTitle
        id="passkeys"
        title="Your passkeys"
        action={
          sec.passkeys.canRegister ? (
            <Button variant="secondary" onClick={add}>
              Add a passkey
            </Button>
          ) : undefined
        }
      >
        A passkey signs you in with your fingerprint, face or device PIN. It stays on your device and cannot be used on a fake website.
      </SectionTitle>

      {!sec.methods.available ? (
        <Unavailable what="Your passkeys" listing={sec.methods} />
      ) : keys.length === 0 ? (
        <p className="text-sm text-muted">No passkeys are registered on this account.</p>
      ) : (
        <Rows>
          {keys.map((k) => (
            <Row
              key={k.id}
              icon={methodIcon(k)}
              title={k.label}
              detail={[k.detail, k.createdAt && `Added ${when(k.createdAt, 'date')}`].filter(Boolean).join(' · ')}
              end={
                sec.passkeys.canRemove ? (
                  <Button variant="ghost" className="text-danger" aria-label={`Remove passkey ${k.label}`} onClick={() => withFreshSignIn(() => setRemoving(k))}>
                    Remove
                  </Button>
                ) : undefined
              }
            />
          ))}
        </Rows>
      )}

      {!sec.passkeys.canRegister && (
        <div className="mt-4">
          <Notice>Adding a passkey from this portal is not available yet. You can still add one when prompted on the IHG sign-in page, where that is offered.</Notice>
        </div>
      )}
      {sec.methods.available && !sec.passkeys.canRemove && keys.length > 0 && (
        <div className="mt-4">
          <Notice>Removing a passkey from this portal is not available yet. Contact {session.content.support.label} if you have lost a device.</Notice>
        </div>
      )}

      <Dialog open={!!removing} title="Remove this passkey?" onClose={() => setRemoving(null)}>
        <p className="text-[0.95rem] leading-relaxed text-ink">
          <span className="font-semibold">{removing?.label}</span> will no longer be able to sign in to your account. You can add it again later.
        </p>
        <div className="mt-6 flex justify-end gap-3">
          <Button variant="secondary" onClick={() => setRemoving(null)}>
            Keep it
          </Button>
          <Button variant="danger" busy={busy} onClick={remove}>
            Remove passkey
          </Button>
        </div>
      </Dialog>
    </Card>
  );
}

export function Security({ view }: { view: 'password' | 'passkeys' }) {
  const { toast } = useSession();
  const sec = useLoad<Sec>('/api/security');
  const me = useLoad<Me>('/api/me');
  const [params, setParams] = useSearchParams();

  useEffect(() => {
    if (params.get('password') === 'returned') {
      toast('You are back from the IHG sign-in page. If you set a new password there, use it next time you sign in.');
      setParams({}, { replace: true });
    }
  }, [params, setParams, toast]);

  if (sec.error) return <Notice tone="danger">{sec.error}</Notice>;
  if (!sec.data) return <Loading label="Loading your security settings" />;

  return view === 'password' ? (
    <>
      <PageHeader eyebrow="Security Center" title="Security & Password">
        Change your password or the email address you sign in with.
      </PageHeader>
      <div className="space-y-6">
        <Password sec={sec.data} />
        {me.data && <EmailChange sec={sec.data} email={me.data.email} onDone={() => void me.reload()} />}
        <Freshness />
      </div>
    </>
  ) : (
    <>
      <PageHeader eyebrow="Security Center" title="Passkeys & Authentication">
        See how you can sign in today and manage your passkeys.
      </PageHeader>
      <div className="space-y-6">
        <Passkeys sec={sec.data} onChange={() => void sec.reload()} />
        <Card aria-labelledby="methods">
          <SectionTitle id="methods" title="All sign-in methods">
            Everything the IHG account service has registered for you.
          </SectionTitle>
          {!sec.data.methods.available ? (
            <Unavailable what="Your sign-in methods" listing={sec.data.methods} />
          ) : (
            <Rows>
              {sec.data.methods.items.map((m) => (
                <Row key={m.id} icon={methodIcon(m)} title={m.label} detail={[m.detail, m.createdAt && `Since ${when(m.createdAt, 'date')}`].filter(Boolean).join(' · ') || undefined} />
              ))}
            </Rows>
          )}
        </Card>
        <Freshness />
      </div>
    </>
  );
}
