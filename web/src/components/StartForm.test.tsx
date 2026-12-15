import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StartForm } from './StartForm';
import { parseServerProfiles, validateProfiles, type ProfileConfig } from '../lib/profiles';
import type { Kind, LaunchSpec } from '../lib/sessions';
import { parseSettings, type SiteSettings } from '../lib/settings';
import shippedJson from '../../public/profiles.json';

// A real React root in jsdom, driven through DOM events: what is under
// test is how the form behaves while somebody types, which a string
// render cannot show.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const config: ProfileConfig = validateProfiles(shippedJson).config;
let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function render(
  offered: Kind[],
  onLaunch: (spec: LaunchSpec, label: string) => Promise<void> = async () => {},
  cfg: ProfileConfig = config,
  settings?: SiteSettings,
) {
  act(() =>
    root.render(<StartForm offered={offered} config={cfg} settings={settings} onLaunch={onLaunch} />),
  );
}

const $ = <T extends Element = HTMLElement>(testid: string) =>
  container.querySelector<T>(`[data-testid="${testid}"]`);

function choose(select: HTMLSelectElement, value: string) {
  act(() => {
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

/** Type as a browser does: the value changes, then React hears an input event. */
function type(input: HTMLInputElement, value: string) {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  act(() => {
    set.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

function click(el: HTMLElement) {
  act(() => el.click());
}

async function submit() {
  await act(async () => {
    $('start')!.click();
  });
}

const options = () => [...$<HTMLSelectElement>('kind')!.options].map((o) => o.value);

describe('the Start form', () => {
  it('lists only the kinds this access point offers', () => {
    render(['jupyter', 'vscode', 'terminal']);
    expect(options()).toEqual(['jupyter', 'vscode', 'terminal']);
  });

  it('lists a desktop where the server offers one', () => {
    render(['jupyter', 'vscode', 'terminal', 'desktop']);
    expect(options()).toContain('desktop');
  });

  it('shows the profiles for the chosen kind, and starts the chosen one', async () => {
    const onLaunch = vi.fn(async () => {});
    render(['jupyter', 'desktop'], onLaunch);
    choose($<HTMLSelectElement>('kind')!, 'desktop');
    expect($('profile-qgis-desktop')).not.toBeNull();
    expect($('profile-jupyterlab')).toBeNull();
    expect($('start')!.textContent).toBe('Start QGIS desktop');
    await submit();
    expect(onLaunch).toHaveBeenCalledWith(
      {
        kind: 'desktop',
        image: 'docker://hub.osg-htc.org/bbockelm_public/qgis-desktop-poc:20261214',
        cpus: 2,
        memory_mb: 8192,
        disk_mb: 30000,
        gpus: undefined,
        submit_lines: undefined,
      },
      'QGIS desktop',
    );
  });

  it('says so when the site offers nothing', () => {
    render([]);
    expect($('nothing-offered')!.textContent).toMatch(/does not offer interactive sessions/);
  });

  it('shows the server’s refusal where the button is', async () => {
    render(['jupyter'], async () => {
      throw new Error('JupyterLab sessions are not offered by this access point.');
    });
    await submit();
    expect($('error')!.textContent).toBe('JupyterLab sessions are not offered by this access point.');
    expect($('error')!.getAttribute('role')).toBe('alert');
  });

  describe('Custom', () => {
    it('keeps exactly what is typed, keystroke by keystroke', () => {
      render(['jupyter']);
      click($('profile-custom')!);
      const cpus = $<HTMLInputElement>('custom-cpus')!;
      // The console's number fields clamp each keystroke, so clearing a
      // field to type "12" produced "1" and then something else.
      type(cpus, '');
      expect(cpus.value).toBe('');
      type(cpus, '1');
      expect(cpus.value).toBe('1');
      type(cpus, '12');
      expect(cpus.value).toBe('12');
      const mem = $<HTMLInputElement>('custom-memory')!;
      type(mem, '0');
      type(mem, '0.');
      expect(mem.value).toBe('0.');
      type(mem, '0.5');
      expect(mem.value).toBe('0.5');
      // Out of range: kept as typed, not corrected.
      type(cpus, '999');
      expect(cpus.value).toBe('999');
    });

    it('explains a bad value on submit, by the field, and starts nothing', async () => {
      const onLaunch = vi.fn(async () => {});
      render(['jupyter'], onLaunch);
      click($('profile-custom')!);
      const cpus = $<HTMLInputElement>('custom-cpus')!;
      type(cpus, '999');
      expect(container.querySelector('.field-error')).toBeNull(); // not while typing
      await submit();
      expect(onLaunch).not.toHaveBeenCalled();
      expect(cpus.getAttribute('aria-invalid')).toBe('true');
      const errId = cpus.getAttribute('aria-describedby')!;
      expect(document.getElementById(errId)!.textContent).toBe('Between 1 and 64.');
      expect(cpus.value).toBe('999');
    });

    it('sends what was typed, in MB', async () => {
      const onLaunch = vi.fn(async () => {});
      render(['vscode'], onLaunch);
      click($('profile-custom')!);
      type($<HTMLInputElement>('custom-image')!, 'ghcr.io/coder/code-server:4.96.4');
      type($<HTMLInputElement>('custom-cpus')!, '4');
      type($<HTMLInputElement>('custom-memory')!, '6');
      type($<HTMLInputElement>('custom-disk')!, '20');
      expect($('custom-gpus')).toBeNull(); // the apps route takes no GPU
      await submit();
      expect(onLaunch).toHaveBeenCalledWith(
        {
          kind: 'vscode',
          image: 'ghcr.io/coder/code-server:4.96.4',
          cpus: 4,
          memory_mb: 6144,
          disk_mb: 20480,
          gpus: undefined,
        },
        'VS Code (custom)',
      );
    });

    it('sends extra submit lines from Advanced, which starts closed', async () => {
      const onLaunch = vi.fn<(spec: LaunchSpec, label: string) => Promise<void>>(async () => {});
      render(['jupyter', 'terminal'], onLaunch);
      click($('profile-custom')!);
      expect(($('advanced') as HTMLDetailsElement).open).toBe(false);
      const lines = $<HTMLTextAreaElement>('custom-submit-lines')!;
      const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
      act(() => {
        set.call(lines, '+ProjectName = "smith_lab"\nrequirements = HasCVMFS\n');
        lines.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await submit();
      expect(onLaunch.mock.calls[0][0]).toMatchObject({
        kind: 'jupyter',
        submit_lines: '+ProjectName = "smith_lab"\nrequirements = HasCVMFS',
      });
      // A terminal takes them too.
      choose($<HTMLSelectElement>('kind')!, 'terminal');
      click($('profile-custom')!);
      expect($('custom-submit-lines')).not.toBeNull();
    });

    it('asks a terminal for no image', () => {
      render(['terminal']);
      click($('profile-custom')!);
      expect($('custom-image')).toBeNull();
      expect($('custom-gpus')).not.toBeNull();
    });
  });

  describe("with the server's profiles", () => {
    const server: ProfileConfig = {
      source: 'server',
      allowCustom: false,
      profiles: parseServerProfiles({
        profiles: [
          {
            id: 'qgis',
            type: 'desktop',
            label: 'QGIS desktop',
            image: 'docker://hub.example.org/qgis:1',
            cpus: 2,
            memory_mb: 8192,
            disk_mb: 30000,
          },
          { id: 'jupyter_gpu', type: 'jupyter', label: 'GPU lab', gpus: 1 },
        ],
      }),
    };

    it('shows what each sets, and launches it by id alone', async () => {
      const onLaunch = vi.fn(async () => {});
      render(['jupyter', 'desktop'], onLaunch, server);
      expect(options()).toEqual(['jupyter', 'desktop']);
      choose($<HTMLSelectElement>('kind')!, 'desktop');
      const choice = $('profile-qgis')!.closest('label')!;
      expect(choice.textContent).toContain('2 CPUs · 8 GB memory · 29.3 GB disk');
      expect(choice.textContent).toContain('docker://hub.example.org/qgis:1');
      expect(choice.querySelector('input:not([type="radio"])')).toBeNull(); // nothing to edit
      await submit();
      expect(onLaunch).toHaveBeenCalledWith({ kind: 'desktop', profile: 'qgis' }, 'QGIS desktop');
    });

    it('shows only what a profile sets', () => {
      render(['jupyter'], undefined, server);
      expect($('profile-jupyter_gpu')!.closest('label')!.textContent).toBe('GPU lab1 GPU');
    });

    it('offers nothing but Custom when the server has no profiles for you', () => {
      render(['jupyter'], undefined, { source: 'server', allowCustom: false, profiles: [] });
      expect($('nothing-offered')!.textContent).toBe('This access point has no session profiles for you.');
      render(['jupyter'], undefined, { source: 'server', allowCustom: true, profiles: [] });
      expect($('profile-custom')).not.toBeNull();
    });
  });

  describe('a name', () => {
    it('goes with the launch when given, trimmed, and not otherwise', async () => {
      const onLaunch = vi.fn<(spec: LaunchSpec, label: string) => Promise<void>>(async () => {});
      render(['jupyter'], onLaunch);
      await submit();
      expect(onLaunch.mock.calls[0][0]).not.toHaveProperty('display_name');
      type($<HTMLInputElement>('name')!, '  thesis plots ');
      await submit();
      expect(onLaunch.mock.calls[1][0]).toMatchObject({ display_name: 'thesis plots' });
    });

    it('is refused, by its field, when too long or holding a line break', async () => {
      const onLaunch = vi.fn(async () => {});
      render(['jupyter'], onLaunch);
      const name = $<HTMLInputElement>('name')!;
      type(name, 'x'.repeat(101));
      await submit();
      expect(onLaunch).not.toHaveBeenCalled();
      expect(name.getAttribute('aria-invalid')).toBe('true');
      type(name, 'a\tb');
      await submit();
      expect(onLaunch).not.toHaveBeenCalled();
      type(name, 'x'.repeat(100));
      await submit();
      expect(onLaunch).toHaveBeenCalledTimes(1);
    });
  });

  describe("with the site's settings", () => {
    const all: Kind[] = ['jupyter', 'vscode', 'desktop', 'terminal'];
    const site = (raw: Record<string, string>) => parseSettings(raw).settings;

    it('lists desktop in the default order where the server offers it', () => {
      render(all);
      expect(options()).toEqual(['jupyter', 'vscode', 'desktop', 'terminal']);
    });

    it('orders and limits the menu by APPS, with a named profile as its own entry', async () => {
      const onLaunch = vi.fn<(spec: LaunchSpec, label: string) => Promise<void>>(async () => {});
      render(all, onLaunch, config, site({ APPS: 'qgis-desktop terminal desktop' }));
      expect(options()).toEqual(['profile:qgis-desktop', 'terminal', 'desktop']);
      const menu = [...$<HTMLSelectElement>('kind')!.options].map((o) => o.textContent);
      expect(menu).toEqual(['QGIS desktop', 'Terminal', 'Desktop']);
      // The profile on its own: no choice to make, no Custom.
      expect($('profile-qgis-desktop')!.textContent).toContain('A Linux desktop with QGIS');
      expect($('profile-custom')).toBeNull();
      expect($('start')!.textContent).toBe('Start QGIS desktop');
      await submit();
      expect(onLaunch.mock.calls[0]).toEqual([
        expect.objectContaining({ kind: 'desktop', image: expect.stringContaining('qgis') }),
        'QGIS desktop',
      ]);
      // Under Desktop it is not repeated: only Custom is left.
      choose($<HTMLSelectElement>('kind')!, 'desktop');
      expect($('profile-qgis-desktop')).toBeNull();
      expect($<HTMLInputElement>('profile-custom')!.checked).toBe(true);
    });

    it('fills the Custom form with the site’s defaults', () => {
      render(all, undefined, config, site({ VSCODE_IMAGE: 'ghcr.io/coder/code-server:4', VSCODE_MEMORY: '6', VSCODE_SUBMIT_LINES: '+A = 1' }));
      choose($<HTMLSelectElement>('kind')!, 'vscode');
      click($('profile-custom')!);
      expect($<HTMLInputElement>('custom-image')!.value).toBe('ghcr.io/coder/code-server:4');
      expect($<HTMLInputElement>('custom-memory')!.value).toBe('6');
      expect($<HTMLInputElement>('custom-cpus')!.value).toBe('1'); // the profile's, as before
      expect($<HTMLTextAreaElement>('custom-submit-lines')!.value).toBe('+A = 1');
      expect(($('advanced') as HTMLDetailsElement).open).toBe(true);
    });

    it('says so when nothing APPS names is here', () => {
      render(['jupyter'], undefined, config, site({ APPS: 'desktop' }));
      expect($('nothing-offered')!.textContent).toMatch(/None of the sessions this app is set up to offer/);
    });
  });
});
