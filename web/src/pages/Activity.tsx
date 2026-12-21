import { operationLabel, when, type ActivityEvent } from '../api';
import { Badge, Card, Loading, Notice, PageHeader } from '../components/ui';
import { useLoad } from '../session';

const OUTCOME = {
  success: { tone: 'ok', label: 'Completed' },
  refused: { tone: 'warn', label: 'Not allowed' },
  failure: { tone: 'danger', label: 'Did not complete' },
} as const;

const REASONS: Record<string, string> = {
  reauthentication_required: 'A recent sign-in was needed first',
  persona: 'Not available for this account type',
  attribute_not_editable: 'Tried to change a detail managed by IHG',
  wrong_confirmation: 'The confirmation code was wrong',
  workflow_failed: 'The request could not be started',
  account_mismatch: 'A different account was used',
};

function detail(e: ActivityEvent) {
  const d = e.details;
  if (typeof d.reason === 'string' && REASONS[d.reason]) return REASONS[d.reason];
  if (Array.isArray(d.attributes) && d.attributes.length) return 'Details: ' + d.attributes.join(', ');
  if (typeof d.scheduledFor === 'string') return 'Scheduled for ' + when(d.scheduledFor, 'date');
  return '';
}

export function Activity() {
  const { data, error } = useLoad<{ events: ActivityEvent[] }>('/api/activity');
  if (error) return <Notice tone="danger">{error}</Notice>;
  if (!data) return <Loading label="Loading your activity" />;

  return (
    <>
      <PageHeader eyebrow="Activity" title="Account Activity">
        Every change made to your account through this portal, including attempts that were not allowed. If you see something you do not recognise, change your password and contact support.
      </PageHeader>

      <Card className="!p-0">
        {data.events.length === 0 ? (
          <p className="p-6 text-sm text-muted">There is no activity to show yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[36rem] text-left text-sm">
              <caption className="sr-only">Account activity, most recent first</caption>
              <thead>
                <tr className="border-b border-line text-xs uppercase tracking-wider text-muted">
                  <th scope="col" className="px-5 py-3 font-semibold sm:px-6">When</th>
                  <th scope="col" className="px-3 py-3 font-semibold">Action</th>
                  <th scope="col" className="px-3 py-3 font-semibold">Result</th>
                  <th scope="col" className="px-5 py-3 font-semibold sm:px-6">Reference</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {data.events.map((e) => (
                  <tr key={e.id}>
                    <td className="whitespace-nowrap px-5 py-3.5 text-muted sm:px-6">{when(e.timestamp)}</td>
                    <td className="px-3 py-3.5">
                      <span className="font-medium text-ink">{operationLabel(e.operation)}</span>
                      {detail(e) && <span className="block text-muted">{detail(e)}</span>}
                    </td>
                    <td className="px-3 py-3.5">
                      <Badge tone={OUTCOME[e.outcome].tone}>{OUTCOME[e.outcome].label}</Badge>
                    </td>
                    <td className="px-5 py-3.5 font-mono text-xs text-muted sm:px-6" title="Quote this reference if you contact support">
                      {e.reference.slice(0, 8)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <p className="mt-3 text-xs text-muted">Showing up to the 100 most recent entries. Quote the reference if you contact support about an entry.</p>
    </>
  );
}
