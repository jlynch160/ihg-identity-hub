import { useEffect, useId, useState, type FormEvent } from 'react';
import { api, type Listing, type Me } from '../api';
import { Button, Card, Facts, Field, Loading, Notice, PageHeader, SectionTitle } from '../components/ui';
import { useLoad, useSession } from '../session';

const LANGUAGES: [string, string][] = [
  ['en-US', 'English (United States)'],
  ['en-GB', 'English (United Kingdom)'],
  ['es-ES', 'Español'],
  ['fr-FR', 'Français'],
  ['de-DE', 'Deutsch'],
  ['it-IT', 'Italiano'],
  ['pt-BR', 'Português (Brasil)'],
  ['ja-JP', '日本語'],
  ['zh-CN', '中文 (简体)'],
  ['ar-AE', 'العربية'],
];

const FIELDS: { key: string; label: string; auto?: string; hint?: string; type?: string }[] = [
  { key: 'displayName', label: 'Display name', auto: 'name', hint: 'How your name appears across IHG services.' },
  { key: 'givenName', label: 'First name', auto: 'given-name' },
  { key: 'surname', label: 'Last name', auto: 'family-name' },
  { key: 'mobilePhone', label: 'Contact phone', auto: 'tel', type: 'tel', hint: 'Include the country code, for example +1 404 555 0142.' },
  { key: 'streetAddress', label: 'Street address', auto: 'street-address' },
  { key: 'city', label: 'City', auto: 'address-level2' },
  { key: 'state', label: 'State or region', auto: 'address-level1' },
  { key: 'postalCode', label: 'Postal code', auto: 'postal-code' },
  { key: 'country', label: 'Country', auto: 'country-name' },
];

const list = (l: Listing<string>) => (l.available ? l.items.join(', ') || 'None' : 'Not available');

export function Profile() {
  const { toast, fail } = useSession();
  const { data, error, reload } = useLoad<Me>('/api/me');
  const [form, setForm] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const langId = useId();

  useEffect(() => {
    if (data) setForm(data.profile);
  }, [data]);

  if (error) return <Notice tone="danger">{error}</Notice>;
  if (!data) return <Loading label="Loading your profile" />;

  const editable = new Set(data.editable);
  const changed = Object.keys(form).filter((k) => editable.has(k) && (form[k] ?? '').trim() !== (data.profile[k] ?? ''));
  const set = (k: string, v: string) => setForm((f) => ({ ...f, [k]: v }));

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!changed.length) return;
    setSaving(true);
    setErrors({});
    try {
      await api('PATCH', '/api/me/profile', Object.fromEntries(changed.map((k) => [k, form[k].trim()])));
      await reload();
      toast('Your profile has been updated.');
    } catch (err) {
      setErrors(fail(err));
    } finally {
      setSaving(false);
    }
  };

  const g = data.governed;
  const languages = LANGUAGES.some(([code]) => code === form.preferredLanguage) || !form.preferredLanguage ? LANGUAGES : [[form.preferredLanguage, form.preferredLanguage] as [string, string], ...LANGUAGES];

  return (
    <>
      <PageHeader eyebrow="My profile" title="Manage My Profile">
        Keep your name, language and contact details up to date. Details that IHG or your organisation manage are shown below for information.
      </PageHeader>

      <div className="space-y-6">
        <Card aria-labelledby="yours">
          <SectionTitle id="yours" title="Your details" />
          {editable.size === 0 && (
            <div className="mb-5">
              <Notice>Your account type can view these details but not change them here.</Notice>
            </div>
          )}
          <form onSubmit={save} noValidate>
            <div className="grid gap-5 sm:grid-cols-2">
              {FIELDS.map((f) => (
                <Field
                  key={f.key}
                  label={f.label}
                  type={f.type || 'text'}
                  autoComplete={f.auto}
                  hint={f.hint}
                  value={form[f.key] ?? ''}
                  onChange={(e) => set(f.key, e.target.value)}
                  error={errors[f.key] ? `${f.label} ${errors[f.key]}.` : undefined}
                  locked={!editable.has(f.key)}
                  required={['displayName', 'givenName', 'surname'].includes(f.key)}
                />
              ))}
              <div>
                <label htmlFor={langId} className="label">
                  Preferred language
                </label>
                <select id={langId} className="input" value={form.preferredLanguage ?? ''} disabled={!editable.has('preferredLanguage')} onChange={(e) => set('preferredLanguage', e.target.value)}>
                  {!form.preferredLanguage && <option value="">Choose a language</option>}
                  {languages.map(([code, name]) => (
                    <option key={code} value={code}>
                      {name}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            {editable.size > 0 && (
              <div className="mt-6 flex flex-wrap items-center justify-end gap-3 border-t border-line pt-5">
                <p className="mr-auto text-sm text-muted" aria-live="polite">
                  {changed.length ? `${changed.length} unsaved ${changed.length === 1 ? 'change' : 'changes'}` : 'No changes to save'}
                </p>
                <Button variant="secondary" disabled={!changed.length || saving} onClick={() => (setForm(data.profile), setErrors({}))}>
                  Discard
                </Button>
                <Button type="submit" disabled={!changed.length} busy={saving}>
                  Save changes
                </Button>
              </div>
            )}
          </form>
        </Card>

        <Card aria-labelledby="governed">
          <SectionTitle id="governed" title="Managed by IHG">
            These details are set by IHG or by your organisation and cannot be changed here. If something looks wrong, contact support.
          </SectionTitle>
          <Facts
            items={[
              ['Email address', data.email],
              ['Persona', g.persona.label],
              ['Organisation ID', g.organisationId || 'None'],
              ['Organisation membership', list(g.organizations)],
              ['Sponsor', list(g.sponsors)],
              ['Assigned roles', list(g.roles)],
              ['Account lifecycle state', g.lifecycleState],
            ]}
          />
          {g.persona.key === 'unknown' && (
            <div className="mt-5">
              <Notice tone="warn">{g.persona.description}</Notice>
            </div>
          )}
        </Card>
      </div>
    </>
  );
}
