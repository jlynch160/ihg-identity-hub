import { Card, PageHeader, SectionTitle } from '../components/ui';
import { useSession } from '../session';

export const HELP_TOPICS: Record<string, { title: string; points: string[] }> = {
  '/': {
    title: 'About your dashboard',
    points: [
      'The dashboard shows who you are signed in as, how you can sign in today, and the most recent changes to your account.',
      'The security overview lists only what the IHG account service has on record. It is not a score.',
      'Choose a card to manage that part of your account.',
    ],
  },
  '/profile': {
    title: 'About your profile',
    points: [
      'You can change your name, preferred language and contact details. Changes are saved when you choose Save changes.',
      'Details marked "Managed by IHG" are set by IHG or your organisation. Contact support if one of them is wrong.',
    ],
  },
  '/security': {
    title: 'About passwords and email',
    points: [
      'Your password is always changed on the IHG sign-in page, so it is never typed into this portal.',
      'To change your sign-in email we first send a code to the new address. Nothing changes until you enter it.',
      'Both actions need a sign-in from the last 15 minutes.',
    ],
  },
  '/passkeys': {
    title: 'About passkeys',
    points: [
      'A passkey uses your fingerprint, face or device PIN. It is stored on your device, not by IHG.',
      'Remove a passkey if you no longer have the device. You will be asked to sign in again first.',
    ],
  },
  '/recovery': {
    title: 'About recovery methods',
    points: [
      'Recovery methods let IHG confirm it is you if you forget your password or lose a device.',
      'Numbers and addresses are partly hidden here so that nobody looking at your screen can read them.',
    ],
  },
  '/privacy': {
    title: 'About privacy and consent',
    points: [
      'Linked applications are IHG services your account can sign in to.',
      'A consent is a permission you gave an application. Withdrawing it stops that application using the information until you agree again.',
    ],
  },
  '/activity': {
    title: 'About account activity',
    points: [
      'This list shows every change made through this portal, including attempts that were not allowed.',
      'If you see something you do not recognise, change your password and contact support, quoting the reference.',
    ],
  },
  '/delete-account': {
    title: 'About account deletion',
    points: [
      'A deletion request starts a waiting period. Your account is removed when it ends, under IHG retention rules.',
      'You can cancel at any time during the waiting period by signing in again.',
    ],
  },
};

export function Help() {
  const { session } = useSession();
  return (
    <>
      <PageHeader eyebrow="Support" title="Help & FAQ">
        Answers to common questions about managing your IHG account.
      </PageHeader>
      <div className="space-y-6">
        <Card aria-labelledby="faq" className="!p-0">
          <div className="px-5 pt-5 sm:px-6 sm:pt-6">
            <SectionTitle id="faq" title="Frequently asked questions" />
          </div>
          <div className="divide-y divide-line border-t border-line">
            {session.content.faq.map((f) => (
              <details key={f.q} className="group px-5 sm:px-6">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-4 py-4 font-medium text-ink [&::-webkit-details-marker]:hidden">
                  {f.q}
                  <span aria-hidden className="text-xl leading-none text-gold-text transition group-open:rotate-45">
                    +
                  </span>
                </summary>
                <p className="pb-5 text-[0.95rem] leading-relaxed text-muted">{f.a}</p>
              </details>
            ))}
          </div>
        </Card>
        <Card aria-labelledby="contact">
          <SectionTitle id="contact" title="Still need help?">
            Our team can help with anything you cannot do here.
          </SectionTitle>
          <a href={session.content.support.url} target="_blank" rel="noreferrer" className="inline-flex min-h-[2.75rem] items-center rounded-xl bg-brand px-4 py-2 text-sm font-semibold text-on-brand hover:opacity-90">
            Contact {session.content.support.label}
            <span className="sr-only"> (opens in a new tab)</span>
          </a>
        </Card>
      </div>
    </>
  );
}
