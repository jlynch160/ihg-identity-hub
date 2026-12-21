import { useId, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, when, type DeletionRequest, type Privacy } from '../api';
import { Button, Card, Facts, Field, Loading, Notice, PageHeader, SectionTitle } from '../components/ui';
import { useLoad, useSession } from '../session';

export function DeleteAccount() {
  const { session, reload: reloadSession, toast, fail, withFreshSignIn } = useSession();
  const { data, error, reload } = useLoad<Privacy>('/api/privacy');
  const [understood, setUnderstood] = useState(false);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ request: DeletionRequest; signedOut: boolean } | null>(null);
  const checkId = useId();
  const navigate = useNavigate();

  // The confirmation stays on screen even though the session has just been ended.
  if (done) {
    return (
      <>
        <PageHeader eyebrow="Account deletion" title="We have received your request" />
        <Card>
          <Notice tone="ok" title="Your account is scheduled for deletion">
            It will be removed on {when(done.request.scheduledFor, 'date')}. We have sent a confirmation to your email address.
          </Notice>
          <div className="mt-6">
            <Facts
              items={[
                ['Requested', when(done.request.requestedAt)],
                ['Scheduled removal', when(done.request.scheduledFor, 'date')],
                ['Waiting period', `${done.request.retentionDays} days`],
                ['Request reference', done.request.workflowReference || done.request.id.slice(0, 8)],
              ]}
            />
          </div>
          <p className="mt-6 text-sm leading-relaxed text-muted">
            {done.signedOut ? 'You have been signed out on all devices. ' : ''}To cancel, sign in again before the removal date and open Account Deletion.
          </p>
          <div className="mt-6 flex justify-end">
            <Button
              onClick={() => {
                void reloadSession().then(() => navigate('/', { replace: true }));
              }}
            >
              Finish
            </Button>
          </div>
        </Card>
      </>
    );
  }

  if (error) return <Notice tone="danger">{error}</Notice>;
  if (!data) return <Loading />;
  const { deletion, retention } = data;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const send = async () => {
      setBusy(true);
      try {
        setDone(await api<{ request: DeletionRequest; signedOut: boolean }>('POST', '/api/deletion', { confirm: 'DELETE', understood: true }));
      } catch (err) {
        fail(err, send);
      } finally {
        setBusy(false);
      }
    };
    withFreshSignIn(send);
  };

  const cancel = () =>
    withFreshSignIn(async () => {
      setBusy(true);
      try {
        await api('DELETE', '/api/deletion');
        await reload();
        toast('Your deletion request has been cancelled. Your account will stay open.');
      } catch (err) {
        fail(err);
      } finally {
        setBusy(false);
      }
    });

  return (
    <>
      <PageHeader eyebrow="Account deletion" title="Account Deletion">
        Ask IHG to remove your account. Please read what happens first.
      </PageHeader>

      <div className="space-y-6">
        {deletion.request ? (
          <Card aria-labelledby="scheduled">
            <SectionTitle id="scheduled" title="Deletion is scheduled" />
            <Notice tone="warn">Your account is due to be removed on {when(deletion.request.scheduledFor, 'date')}. You can cancel until then.</Notice>
            <div className="mt-6">
              <Facts
                items={[
                  ['Requested', when(deletion.request.requestedAt)],
                  ['Scheduled removal', when(deletion.request.scheduledFor, 'date')],
                  ['Request reference', deletion.request.workflowReference || deletion.request.id.slice(0, 8)],
                ]}
              />
            </div>
            <div className="mt-6 flex justify-end">
              <Button busy={busy} onClick={cancel}>
                Cancel deletion and keep my account
              </Button>
            </div>
          </Card>
        ) : (
          <>
            <Card aria-labelledby="what">
              <SectionTitle id="what" title="What happens when you ask">
                {retention.summary}
              </SectionTitle>
              <ol className="list-decimal space-y-2 pl-5 text-sm leading-relaxed text-ink">
                <li>We record your request and pass it to IHG's account lifecycle process.</li>
                <li>You are signed out on every device.</li>
                <li>
                  A waiting period of <strong>{retention.days} days</strong> begins.
                </li>
                <li>When it ends, your account is removed in line with IHG's retention rules.</li>
              </ol>
              <ul className="mt-5 list-disc space-y-2 border-t border-line pt-5 pl-5 text-sm leading-relaxed text-muted">
                {retention.points.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
              {!retention.confirmed && session.mode === 'demo' && (
                <p className="mt-4 text-xs text-muted">Demonstration: the waiting period and retention wording are placeholders until IHG's privacy rules are confirmed.</p>
              )}
            </Card>

            <Card aria-labelledby="confirm">
              <SectionTitle id="confirm" title="Confirm your request" />
              {!deletion.allowed ? (
                <Notice>Accounts of your type cannot be deleted here. Please ask your sponsor or organisation administrator, or contact {session.content.support.label}.</Notice>
              ) : !deletion.workflowReady ? (
                <Notice tone="warn">Account deletion is not available right now. Please contact {session.content.support.label}.</Notice>
              ) : (
                <form onSubmit={submit} noValidate className="space-y-5">
                  <div className="flex items-start gap-3">
                    <input id={checkId} type="checkbox" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} className="mt-1 h-5 w-5 shrink-0 rounded border-line accent-[rgb(var(--brand))]" />
                    <label htmlFor={checkId} className="text-sm leading-relaxed text-ink">
                      I understand that my account will be removed after {retention.days} days, that I will be signed out now, and that some records are kept where the law requires it.
                    </label>
                  </div>
                  <div className="max-w-xs">
                    <Field label="Type DELETE to confirm" value={typed} autoComplete="off" autoCapitalize="characters" spellCheck={false} onChange={(e) => setTyped(e.target.value)} />
                  </div>
                  <p className="text-sm text-muted">You will be asked to sign in again if your last sign-in was more than {Math.round(session.freshWindowSeconds / 60)} minutes ago.</p>
                  <div className="flex justify-end">
                    <Button type="submit" variant="danger" busy={busy} disabled={!understood || typed !== 'DELETE'}>
                      Request account deletion
                    </Button>
                  </div>
                  {deletion.simulated && <p className="text-xs text-muted">Demonstration: the request is handed to a simulated lifecycle process. No account is removed.</p>}
                </form>
              )}
            </Card>
          </>
        )}
      </div>
    </>
  );
}
