import { useId, useState } from 'react';
import {
  customDefaults,
  parseCustom,
  profileSpec,
  resourceSummary,
  type CustomFields,
  type FieldErrors,
  type Profile,
  type ProfileConfig,
} from '../lib/profiles';
import { KIND_INFO, displayNameError, type Kind, type LaunchSpec } from '../lib/sessions';
import { entryKind, entryValue, resolveEntries, type SiteSettings } from '../lib/settings';

const CUSTOM = '__custom__';

const NO_SETTINGS: SiteSettings = { defaults: {} };

/**
 * Start a session: which app, then which of the site's profiles for it.
 *
 * The menu is the kinds this access point offers that have a profile or
 * a Custom choice under them -- or, where the site set APPS, the kinds
 * and profiles it names, in its order (lib/settings.ts). "Custom" asks
 * for the image and the resources directly.
 */
export function StartForm({
  offered,
  config,
  settings = NO_SETTINGS,
  onLaunch,
}: {
  offered: Kind[];
  config: ProfileConfig;
  settings?: SiteSettings;
  /** Resolves when the session is submitted; rejects with a message to show. */
  onLaunch: (spec: LaunchSpec, label: string) => Promise<void>;
}) {
  const { entries } = resolveEntries(offered, config, settings.apps);
  const [entryKey, setEntryKey] = useState<string | undefined>();
  const entry = entries.find((e) => entryValue(e) === entryKey) ?? entries[0];
  const current = entry && entryKind(entry);
  const profiles = !entry ? [] : entry.type === 'kind' ? entry.profiles : [entry.profile];
  const allowCustom = entry?.type === 'kind' && config.allowCustom;
  const [choice, setChoice] = useState<string>('');
  const chosen =
    choice === CUSTOM && allowCustom
      ? CUSTOM
      : (profiles.find((p) => p.id === choice)?.id ?? profiles[0]?.id ?? CUSTOM);
  const [custom, setCustom] = useState<Partial<Record<Kind, CustomFields>>>({});
  const [name, setName] = useState('');
  const [showErrors, setShowErrors] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const uid = useId();

  if (!current) {
    return (
      <p className="notice" data-testid="nothing-offered">
        {offered.length === 0
          ? 'This access point does not offer interactive sessions.'
          : settings.apps
            ? 'None of the sessions this app is set up to offer are available here. Ask the people who run it.'
            : config.source === 'server'
              ? 'This access point has no session profiles for you.'
              : 'This app has no profiles for the sessions this access point offers. Ask the people who run it.'}
      </p>
    );
  }

  const fields = custom[current] ?? customDefaults(current, config, settings.defaults[current]);
  const parsed = chosen === CUSTOM ? parseCustom(current, fields) : undefined;
  const fieldErrors: FieldErrors = (showErrors && parsed?.errors) || {};
  const nameError = showErrors ? displayNameError(name) : undefined;
  const profile = profiles.find((p) => p.id === chosen);
  const info = KIND_INFO[current];

  const setField = (k: keyof CustomFields, v: string) =>
    setCustom((c) => ({ ...c, [current]: { ...fields, [k]: v } }));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    let spec: LaunchSpec;
    let label: string;
    if (displayNameError(name) || (chosen === CUSTOM && !parsed?.spec)) {
      setShowErrors(true);
      return;
    }
    if (chosen === CUSTOM) {
      spec = parsed!.spec!;
      label = `${info.title} (custom)`;
    } else {
      spec = profileSpec(profile!);
      label = profile!.label;
    }
    if (name.trim()) spec = { ...spec, display_name: name.trim() };
    setBusy(true);
    try {
      await onLaunch(spec, label);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} noValidate data-testid="start-form">
      <label htmlFor={`${uid}-kind`}>
        <span>App</span>
      </label>
      <select
        id={`${uid}-kind`}
        data-testid="kind"
        value={entryValue(entry)}
        onChange={(e) => {
          setEntryKey(e.target.value);
          setChoice('');
          setShowErrors(false);
          setError(null);
        }}
      >
        {entries.map((e) => (
          <option key={entryValue(e)} value={entryValue(e)}>
            {e.type === 'kind' ? KIND_INFO[e.kind].title : e.profile.label}
          </option>
        ))}
      </select>

      {entry.type === 'profile' ? (
        <div className="choice single" data-testid={`profile-${entry.profile.id}`}>
          <ProfileText profile={entry.profile} />
        </div>
      ) : (
        <fieldset className="profiles">
          <legend>Profile</legend>
          {profiles.map((p) => (
            <ProfileChoice
              key={p.id}
              name={`${uid}-profile`}
              profile={p}
              checked={chosen === p.id}
              onChange={() => setChoice(p.id)}
            />
          ))}
          {allowCustom && (
            <label className="choice">
              <input
                type="radio"
                name={`${uid}-profile`}
                value={CUSTOM}
                data-testid="profile-custom"
                checked={chosen === CUSTOM}
                onChange={() => setChoice(CUSTOM)}
              />
              <span className="choice-text">
                <strong>Custom</strong>
                <span className="meta">
                  Choose the {info.takesImage ? 'image and ' : ''}resources yourself.
                </span>
              </span>
            </label>
          )}
        </fieldset>
      )}

      {chosen === CUSTOM && (
        <fieldset className="custom" data-testid="custom-fields">
          <legend>Custom {info.title}</legend>
          {info.takesImage && (
            <TextField
              id={`${uid}-image`}
              label="Container image"
              hint={
                current === 'vscode'
                  ? 'An administrator may have pinned one; if so, this is ignored.'
                  : undefined
              }
              placeholder={info.imageHint}
              value={fields.image}
              error={fieldErrors.image}
              onChange={(v) => setField('image', v)}
              wide
              testid="custom-image"
            />
          )}
          <div className="resources">
            <TextField
              id={`${uid}-cpus`}
              label="CPUs"
              inputMode="numeric"
              value={fields.cpus}
              error={fieldErrors.cpus}
              onChange={(v) => setField('cpus', v)}
              testid="custom-cpus"
            />
            <TextField
              id={`${uid}-memory`}
              label="Memory (GB)"
              inputMode="decimal"
              value={fields.memoryGB}
              error={fieldErrors.memoryGB}
              onChange={(v) => setField('memoryGB', v)}
              testid="custom-memory"
            />
            <TextField
              id={`${uid}-disk`}
              label="Disk (GB)"
              inputMode="decimal"
              value={fields.diskGB}
              error={fieldErrors.diskGB}
              onChange={(v) => setField('diskGB', v)}
              testid="custom-disk"
            />
            {info.takesGpus && (
              <TextField
                id={`${uid}-gpus`}
                label="GPUs"
                inputMode="numeric"
                value={fields.gpus}
                error={fieldErrors.gpus}
                onChange={(v) => setField('gpus', v)}
                testid="custom-gpus"
              />
            )}
          </div>
          <details
            className="advanced"
            data-testid="advanced"
            open={fields.submitLines !== '' || undefined}
          >
            <summary>Advanced</summary>
            <div className="field wide">
              <label htmlFor={`${uid}-submit-lines`}>
                <span>Additional submit file lines</span>
              </label>
              <textarea
                id={`${uid}-submit-lines`}
                rows={3}
                spellCheck={false}
                autoComplete="off"
                value={fields.submitLines}
                placeholder={'+ProjectName = "smith_lab"'}
                aria-describedby={`${uid}-submit-lines-hint`}
                data-testid="custom-submit-lines"
                onChange={(e) => setField('submitLines', e.target.value)}
              />
              <span className="meta" id={`${uid}-submit-lines-hint`}>
                One per line.
              </span>
            </div>
          </details>
        </fieldset>
      )}

      <TextField
        id={`${uid}-name`}
        label="Name (optional)"
        hint="To tell your sessions apart."
        value={name}
        error={nameError}
        onChange={setName}
        wide
        testid="name"
      />

      <div className="submit-row">
        <button type="submit" disabled={busy} data-testid="start">
          {busy ? 'Starting…' : `Start ${chosen === CUSTOM ? info.title : profile!.label}`}
        </button>
      </div>
      {error && (
        <p className="notice error" role="alert" data-testid="error">
          {error}
        </p>
      )}
    </form>
  );
}

function ProfileChoice({
  name,
  profile,
  checked,
  onChange,
}: {
  name: string;
  profile: Profile;
  checked: boolean;
  onChange: () => void;
}) {
  return (
    <label className="choice">
      <input
        type="radio"
        name={name}
        value={profile.id}
        data-testid={`profile-${profile.id}`}
        checked={checked}
        onChange={onChange}
      />
      <ProfileText profile={profile} />
    </label>
  );
}

/** What a profile is, read-only: a server profile is launched by its id, and the server fills in what it sets. */
function ProfileText({ profile }: { profile: Profile }) {
  return (
    <span className="choice-text">
      <strong>{profile.label}</strong>
      {profile.description && <span>{profile.description}</span>}
      {resourceSummary(profile) && <span className="meta">{resourceSummary(profile)}</span>}
      {profile.image && <span className="meta image">{profile.image}</span>}
    </span>
  );
}

/**
 * A text input that keeps exactly what was typed.
 *
 * Numbers are typed into a plain text field (with a numeric keyboard on
 * a phone) and parsed when the form is sent; see the note on the custom
 * form in lib/profiles.ts for why nothing here rewrites the value.
 */
function TextField({
  id,
  label,
  hint,
  value,
  error,
  onChange,
  placeholder,
  inputMode,
  wide,
  testid,
}: {
  id: string;
  label: string;
  hint?: string;
  value: string;
  error?: string;
  onChange: (v: string) => void;
  placeholder?: string;
  inputMode?: 'numeric' | 'decimal';
  wide?: boolean;
  testid?: string;
}) {
  const described = [hint ? `${id}-hint` : '', error ? `${id}-error` : ''].filter(Boolean);
  return (
    <div className={`field${wide ? ' wide' : ''}`}>
      <label htmlFor={id}>
        <span>{label}</span>
      </label>
      <input
        id={id}
        type="text"
        inputMode={inputMode}
        autoComplete="off"
        spellCheck={false}
        value={value}
        placeholder={placeholder}
        aria-invalid={error ? true : undefined}
        aria-describedby={described.length ? described.join(' ') : undefined}
        data-testid={testid}
        onChange={(e) => onChange(e.target.value)}
      />
      {hint && (
        <span className="meta" id={`${id}-hint`}>
          {hint}
        </span>
      )}
      {error && (
        <span className="field-error" id={`${id}-error`}>
          {error}
        </span>
      )}
    </div>
  );
}
