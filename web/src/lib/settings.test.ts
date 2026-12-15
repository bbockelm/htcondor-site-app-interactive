import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { customDefaults, parseServerProfiles, type ProfileConfig } from './profiles';
import { entryValue, parseSettings, resolveEntries, SETTING_NAMES } from './settings';

describe('reading the site settings', () => {
  it('is the built-in behavior when nothing is set, or the server is too old to say', () => {
    for (const raw of [undefined, null, {}, 'nonsense', ['APPS']]) {
      expect(parseSettings(raw)).toEqual({ settings: { defaults: {} }, warnings: [] });
    }
  });

  it('reads APPS as a list, by commas or spaces, lower-cased', () => {
    expect(parseSettings({ APPS: 'QGIS, jupyter  terminal,,desktop' }).settings.apps).toEqual([
      'qgis',
      'jupyter',
      'terminal',
      'desktop',
    ]);
  });

  it('treats an APPS that names nothing as unset, and says so', () => {
    const r = parseSettings({ APPS: ' , ' });
    expect(r.settings.apps).toBeUndefined();
    expect(r.warnings).toEqual(['Setting APPS (" , ") names nothing. Using the built-in default.']);
  });

  it('reads per-kind Custom defaults, in the form’s own units', () => {
    const { settings, warnings } = parseSettings({
      JUPYTER_IMAGE: ' quay.io/jupyter/minimal-notebook:2026-12 ',
      JUPYTER_CPUS: '4',
      JUPYTER_MEMORY: '16',
      JUPYTER_DISK: '0.5',
      JUPYTER_GPUS: '1',
      TERMINAL_SUBMIT_LINES: '+ProjectName = "lab"\\n requirements = HasCVMFS ',
    });
    expect(warnings).toEqual([]);
    expect(settings.defaults).toEqual({
      jupyter: {
        image: 'quay.io/jupyter/minimal-notebook:2026-12',
        cpus: '4',
        memoryGB: '16',
        diskGB: '0.5',
        gpus: '1',
      },
      terminal: { submitLines: '+ProjectName = "lab"\nrequirements = HasCVMFS' },
    });
  });

  it('falls back to the built-in default for a value that does not parse, with a warning', () => {
    const { settings, warnings } = parseSettings({
      VSCODE_CPUS: 'lots',
      VSCODE_MEMORY: '9000',
      DESKTOP_IMAGE: 'two words',
      TERMINAL_GPUS: '1.5',
      JUPYTER_CPUS: 4,
      DESKTOP_CPUS: '2',
    });
    expect(settings.defaults).toEqual({ desktop: { cpus: '2' } });
    expect(warnings).toEqual([
      'Setting JUPYTER_CPUS: expected text, got 4. Using the built-in default.',
      'Setting VSCODE_CPUS ("lots"): CPUs must be a whole number. Using the built-in default.',
      'Setting VSCODE_MEMORY ("9000"): Between 256 MB and 256 GB. Using the built-in default.',
      'Setting DESKTOP_IMAGE ("two words"): It must be one image name, with no spaces. Using the built-in default.',
      'Setting TERMINAL_GPUS ("1.5"): GPUs must be a whole number. Using the built-in default.',
    ]);
  });

  it('reads no field a kind does not take', () => {
    expect(parseSettings({ TERMINAL_IMAGE: 'x', VSCODE_GPUS: '1' }).settings.defaults).toEqual({});
    expect(SETTING_NAMES).not.toContain('TERMINAL_IMAGE');
    expect(SETTING_NAMES).not.toContain('DESKTOP_GPUS');
  });

  it('puts the site’s defaults ahead of the first profile in the Custom form', () => {
    const config: ProfileConfig = { source: 'bundle', allowCustom: true, profiles: [] };
    const { settings } = parseSettings({ VSCODE_IMAGE: 'img:1', VSCODE_MEMORY: '6' });
    expect(customDefaults('vscode', config, settings.defaults.vscode)).toMatchObject({
      image: 'img:1',
      cpus: '1',
      memoryGB: '6',
    });
  });
});

describe('app.yaml', () => {
  // The server hands the page only the settings app.yaml declares, so
  // one the code reads but the file does not declare is never set.
  it('declares exactly the settings the app reads, each with a description and default', () => {
    const yaml = readFileSync(resolve(__dirname, '../../../app.yaml'), 'utf8');
    const block = yaml.slice(yaml.indexOf('\nsettings:'));
    const declared = [...block.matchAll(/^ {2}- name: (\S+)$/gm)].map((m) => m[1]);
    expect(declared).toEqual([...SETTING_NAMES]);
    const items = block.split(/^ {2}- /m).slice(1);
    for (const item of items) {
      expect(item, item).toMatch(/^ {4}description: \S/m);
      expect(item, item).toMatch(/^ {4}default: /m);
    }
  });
});

describe('the Start form menu', () => {
  const config: ProfileConfig = {
    source: 'server',
    allowCustom: true,
    profiles: parseServerProfiles({
      profiles: [
        { id: 'qgis', type: 'desktop', label: 'QGIS desktop' },
        { id: 'lab', type: 'jupyter', label: 'Lab' },
        { id: 'gpu_lab', type: 'jupyter', label: 'GPU lab' },
      ],
    }),
  };
  const all = ['jupyter', 'vscode', 'desktop', 'terminal'] as const;
  const values = (r: ReturnType<typeof resolveEntries>) => r.entries.map(entryValue);

  it('unset: every offered kind, in the server’s order, desktop included', () => {
    const r = resolveEntries(all, config, undefined);
    expect(values(r)).toEqual(['jupyter', 'vscode', 'desktop', 'terminal']);
    expect(r.skipped).toEqual([]);
  });

  it('set: its entries in its order, a named profile on its own and not under its kind', () => {
    const r = resolveEntries(all, config, ['qgis', 'terminal', 'jupyter', 'desktop']);
    expect(values(r)).toEqual(['profile:qgis', 'terminal', 'jupyter', 'desktop']);
    const desktop = r.entries.find((e) => e.type === 'kind' && e.kind === 'desktop');
    expect(desktop?.type === 'kind' && desktop.profiles.map((p) => p.id)).toEqual([]);
    const jupyter = r.entries.find((e) => e.type === 'kind' && e.kind === 'jupyter');
    expect(jupyter?.type === 'kind' && jupyter.profiles.map((p) => p.id)).toEqual(['lab', 'gpu_lab']);
  });

  it('leaves out, with a reason for the console, what this access point cannot serve', () => {
    const r = resolveEntries(['jupyter', 'vscode', 'terminal'], config, [
      'rstudio',
      'desktop',
      'qgis',
      'jupyter',
      'jupyter',
    ]);
    expect(values(r)).toEqual(['jupyter']);
    expect(r.skipped).toEqual([
      'APPS: "rstudio" left out: it is neither an app nor a profile this access point has.',
      'APPS: "desktop" left out: this access point does not offer Desktop.',
      'APPS: "qgis" left out: it is a Desktop profile, which this access point does not offer.',
    ]);
  });

  it('leaves out a kind with nothing to start under it', () => {
    const noCustom = { ...config, allowCustom: false };
    const r = resolveEntries(all, noCustom, ['qgis', 'desktop', 'vscode']);
    expect(values(r)).toEqual(['profile:qgis']);
    expect(r.skipped).toHaveLength(2);
  });
});
