import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Apps20Regular, Open16Regular } from '@fluentui/react-icons';
import { api, when, type Privacy as P } from '../api';
import { Badge, Button, Card, Dialog, Loading, Notice, PageHeader, Row, Rows, SectionTitle, Unavailable } from '../components/ui';
import { useLoad, useSession } from '../session';

export function Privacy() {
  const { toast, fail, withFreshSignIn } = useSession();
  const { data, error, reload } = useLoad<P>('/api/privacy');
  const [target, setTarget] = useState<P['consents']['items'][number] | null>(null);
  const [busy, setBusy] = useState(false);

  if (error) return <Notice tone="danger">{error}</Notice>;
  if (!data) return <Loading label="Loading your privacy settings" />;

  const withdraw = async () => {
    if (!target) return;
    setBusy(true);
    try {
      await api('DELETE', '/api/privacy/consents/' + encodeURIComponent(target.id));
      setTarget(null);
      await reload();
      toast('Your consent has been withdrawn.');
    } catch (e) {
      setTarget(null);
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHeader eyebrow="Privacy" title="Privacy & Consent">
        See which IHG applications are linked to your account and what you have agreed to share with them.
      </PageHeader>

      <div className="space-y-6">
        <Card aria-labelledby="apps">
          <SectionTitle id="apps" title="Applications linked to your account" />
          {!data.apps.available ? (
            <Unavailable what="Your linked applications" listing={data.apps} />
          ) : data.apps.items.length === 0 ? (
            <p className="text-sm text-muted">No applications are linked to this account.</p>
          ) : (
            <Rows>
              {data.apps.items.map((a) => (
                <Row key={a.id} icon={<Apps20Regular />} title={a.name} detail={a.since ? `Linked since ${when(a.since, 'date')}` : undefined} />
              ))}
            </Rows>
          )}
        </Card>

        <Card aria-labelledby="consents">
          <SectionTitle id="consents" title="What you have agreed to">
            Each entry is a permission you gave an application to use part of your IHG information.
          </SectionTitle>
          {!data.consents.available ? (
            <Unavailable what="Your consents" listing={data.consents} />
          ) : data.consents.items.length === 0 ? (
            <p className="text-sm text-muted">There are no consents recorded for this account.</p>
          ) : (
            <Rows>
              {data.consents.items.map((c) => (
                <Row
                  key={c.id}
                  title={c.appName}
                  detail={
                    <span className="mt-1 flex flex-wrap items-center gap-1.5">
                      <span>Can use {c.resourceName}:</span>
                      {c.scopes.map((s) => (
                        <Badge key={s}>{s}</Badge>
                      ))}
                    </span>
                  }
                  end={
                    data.canRevokeConsent ? (
                      <Button variant="ghost" className="text-danger" aria-label={`Withdraw consent for ${c.appName}`} onClick={() => withFreshSignIn(() => setTarget(c))}>
                        Withdraw
                      </Button>
                    ) : undefined
                  }
                />
              ))}
            </Rows>
          )}
          {data.consents.available && data.consents.items.length > 0 && !data.canRevokeConsent && (
            <div className="mt-4">
              <Notice>Consent cannot be withdrawn from this portal yet. Use the privacy links below to make a request.</Notice>
            </div>
          )}
        </Card>

        <div className="grid gap-6 lg:grid-cols-2">
          <Card aria-labelledby="links">
            <SectionTitle id="links" title="IHG privacy information" />
            <ul className="space-y-2.5">
              {data.links.map((l) => (
                <li key={l.url}>
                  <a href={l.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 font-medium text-ink underline underline-offset-2">
                    {l.label} <Open16Regular aria-hidden />
                    <span className="sr-only">(opens in a new tab)</span>
                  </a>
                </li>
              ))}
            </ul>
          </Card>

          <Card aria-labelledby="deletion">
            <SectionTitle id="deletion" title="Delete your account" />
            {data.deletion.request ? (
              <Notice tone="warn" title="Deletion is scheduled">
                Your account is due to be removed on {when(data.deletion.request.scheduledFor, 'date')}.{' '}
                <Link to="/delete-account" className="font-semibold underline underline-offset-2">
                  View or cancel
                </Link>
              </Notice>
            ) : (
              <>
                <p className="mb-4 text-sm leading-relaxed text-muted">{data.retention.summary}</p>
                <Link to="/delete-account" className="font-semibold text-gold-text underline underline-offset-2">
                  Request account deletion
                </Link>
              </>
            )}
          </Card>
        </div>
      </div>

      <Dialog open={!!target} title="Withdraw this consent?" onClose={() => setTarget(null)}>
        <p className="text-[0.95rem] leading-relaxed text-ink">
          <span className="font-semibold">{target?.appName}</span> will no longer be able to use your {target?.resourceName} information. It may ask you to agree again the next time you use it.
        </p>
        <div className="mt-6 flex justify-end gap-3">
          <Button variant="secondary" onClick={() => setTarget(null)}>
            Keep it
          </Button>
          <Button variant="danger" busy={busy} onClick={withdraw}>
            Withdraw consent
          </Button>
        </div>
      </Dialog>
    </>
  );
}
