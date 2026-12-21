import { useState, type FormEvent } from 'react';
import { api, type Security } from '../api';
import { Button, Card, Dialog, Field, Loading, Notice, PageHeader, Row, Rows, SectionTitle, Unavailable } from '../components/ui';
import { useLoad, useSession } from '../session';
import { methodIcon } from './Dashboard';

export function Recovery() {
  const { session, toast, fail, withFreshSignIn } = useSession();
  const { data, error, reload } = useLoad<Security>('/api/security');
  const [editing, setEditing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [cc, setCc] = useState('+1');
  const [number, setNumber] = useState('');
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);

  if (error) return <Notice tone="danger">{error}</Notice>;
  if (!data) return <Loading label="Loading your recovery methods" />;

  const methods = data.methods.items.filter((m) => m.kind === 'phone' || m.kind === 'email' || m.kind === 'authenticator');
  const phone = methods.find((m) => m.kind === 'phone');

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setProblem('');
    try {
      await api('PUT', '/api/security/recovery/phone', { phone: `${cc.trim()} ${number.replace(/\D/g, '')}` });
      setEditing(false);
      setNumber('');
      await reload();
      toast('Your recovery phone has been saved. We have sent a notice to your email address.');
    } catch (err) {
      const f = fail(err);
      setProblem(f.phone ? 'Enter the country code (for example +1) and the number without spaces.' : '');
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    setBusy(true);
    try {
      await api('DELETE', '/api/security/recovery/phone');
      setRemoving(false);
      await reload();
      toast('Your recovery phone has been removed. We have sent a notice to your email address.');
    } catch (err) {
      setRemoving(false);
      fail(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHeader eyebrow="Security Center" title="Recovery Methods">
        These are the ways IHG can confirm it is you if you forget your password or lose a device.
      </PageHeader>

      <div className="space-y-6">
        <Card aria-labelledby="registered">
          <SectionTitle
            id="registered"
            title="Registered recovery methods"
            action={
              data.recovery.canUpdate ? (
                <Button variant="secondary" onClick={() => withFreshSignIn(() => (setProblem(''), setEditing(true)))}>
                  {phone ? 'Change recovery phone' : 'Add a recovery phone'}
                </Button>
              ) : undefined
            }
          />
          {!data.methods.available ? (
            <Unavailable what="Your recovery methods" listing={data.methods} />
          ) : methods.length === 0 ? (
            <p className="text-sm text-muted">No recovery phone, email or authenticator app is registered. Your sign-in email address is still used to reset your password.</p>
          ) : (
            <Rows>
              {methods.map((m) => (
                <Row
                  key={m.id}
                  icon={methodIcon(m)}
                  title={m.label}
                  detail={m.detail || undefined}
                  end={
                    m.kind === 'phone' && data.recovery.canUpdate ? (
                      <Button variant="ghost" className="text-danger" aria-label="Remove recovery phone" onClick={() => withFreshSignIn(() => setRemoving(true))}>
                        Remove
                      </Button>
                    ) : undefined
                  }
                />
              ))}
            </Rows>
          )}
          {data.methods.available && !data.recovery.canUpdate && (
            <div className="mt-4">
              <Notice>Recovery methods cannot be changed from this portal yet. Contact {session.content.support.label} if you need to update them.</Notice>
            </div>
          )}
        </Card>

        <Card aria-labelledby="guide">
          <SectionTitle id="guide" title="Good to know" />
          <ul className="list-disc space-y-2 pl-5 text-sm leading-relaxed text-muted">
            <li>Numbers and addresses are partly hidden on this page on purpose.</li>
            <li>Use a phone number only you can reach. Shared or work switchboard numbers cannot receive codes reliably.</li>
            <li>Every change here is confirmed by email and listed in Account Activity.</li>
          </ul>
        </Card>
      </div>

      <Dialog open={editing} title={phone ? 'Change recovery phone' : 'Add a recovery phone'} onClose={() => setEditing(false)}>
        <form onSubmit={save} noValidate className="space-y-5">
          <p className="text-sm leading-relaxed text-muted">IHG may send a code to this number to confirm it is you.</p>
          <div className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-3">
            <Field label="Country code" value={cc} inputMode="tel" autoComplete="tel-country-code" onChange={(e) => setCc(e.target.value)} required />
            <Field label="Phone number" value={number} type="tel" inputMode="tel" autoComplete="tel-national" onChange={(e) => setNumber(e.target.value)} error={problem || undefined} required />
          </div>
          <div className="flex justify-end gap-3">
            <Button variant="secondary" onClick={() => setEditing(false)}>
              Cancel
            </Button>
            <Button type="submit" busy={busy} disabled={!number}>
              Save phone
            </Button>
          </div>
        </form>
      </Dialog>

      <Dialog open={removing} title="Remove recovery phone?" onClose={() => setRemoving(false)}>
        <p className="text-[0.95rem] leading-relaxed text-ink">IHG will no longer be able to send codes to this number. Make sure you have another way to recover your account.</p>
        <div className="mt-6 flex justify-end gap-3">
          <Button variant="secondary" onClick={() => setRemoving(false)}>
            Keep it
          </Button>
          <Button variant="danger" busy={busy} onClick={remove}>
            Remove phone
          </Button>
        </div>
      </Dialog>
    </>
  );
}
