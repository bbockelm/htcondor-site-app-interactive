import { describe, expect, it } from 'vitest';
import {
  customDefaults,
  formatMB,
  parseCustom,
  parseServerProfiles,
  profileSpec,
  profilesFor,
  resourceSummary,
  startableKinds,
  validateProfiles,
  type ProfileConfig,
} from './profiles';
// The file the bundle ships, as the site will have edited it.
import shippedJson from '../../public/profiles.json';

const shipped: unknown = shippedJson;

const base = { id: 'p', type: 'jupyter', label: 'P', cpus: 1, memory_mb: 1024, disk_mb: 1024 };
const check = (profiles: unknown[], extra: Record<string, unknown> = {}) =>
  validateProfiles({ profiles, ...extra });

describe('the shipped profiles.json', () => {
  const { config, errors } = validateProfiles(shipped);

  it('checks clean', () => {
    expect(errors).toEqual([]);
  });

  it('has the QGIS desktop the site asked for', () => {
    const qgis = config.profiles.find((p) => p.id === 'qgis-desktop');
    expect(qgis).toMatchObject({
      type: 'desktop',
      label: 'QGIS desktop',
      image: 'docker://hub.osg-htc.org/bbockelm_public/qgis-desktop-poc:20261214',
      cpus: 2,
      memory_mb: 8192,
      disk_mb: 30000,
    });
  });

  it('has a plain JupyterLab', () => {
    const lab = config.profiles.find((p) => p.id === 'jupyterlab');
    expect(lab?.type).toBe('jupyter');
    expect(lab?.gpus).toBeUndefined();
  });

  it('offers Custom', () => {
    expect(config.allowCustom).toBe(true);
  });
});

describe('checking profiles', () => {
  it('accepts a minimal profile', () => {
    const r = check([base]);
    expect(r.errors).toEqual([]);
    expect(r.config.profiles[0]).toMatchObject({ id: 'p', type: 'jupyter', cpus: 1 });
    expect(r.config.allowCustom).toBe(false);
  });

  it('refuses a misspelt key rather than ignoring it', () => {
    const r = check([{ ...base, memory: 8192 }]);
    expect(r.errors).toEqual(['profile "p": unknown key "memory"']);
    expect(r.config.profiles).toEqual([]);
  });

  it('refuses an unknown type, and names it', () => {
    expect(check([{ ...base, type: 'rstudio' }]).errors[0]).toMatch(/type must be one of .* not "rstudio"/);
  });

  it('refuses a GPU on a kind whose route takes none', () => {
    // POST /apps decodes leniently: a gpus field would be dropped in
    // silence and the session started without one.
    expect(check([{ ...base, type: 'desktop', gpus: 1 }]).errors[0]).toMatch(/no GPU request for Desktop/);
    expect(check([{ ...base, type: 'vscode', gpus: 1 }]).errors[0]).toMatch(/no GPU request for VS Code/);
    expect(check([{ ...base, type: 'vscode', gpus: 0 }]).errors).toEqual([]);
    expect(check([{ ...base, type: 'jupyter', gpus: 2 }]).errors).toEqual([]);
  });

  it('refuses an image on a terminal', () => {
    expect(check([{ ...base, type: 'terminal', image: 'x' }]).errors[0]).toMatch(/takes no image/);
  });

  it('refuses numbers the server would refuse', () => {
    const errs = check([{ ...base, cpus: 0, memory_mb: 100, disk_mb: 2.5 }]).errors;
    expect(errs).toEqual([
      'profile "p": cpus must be between 1 and 64, not 0',
      'profile "p": memory_mb must be between 256 and 262144, not 100',
      'profile "p": disk_mb must be a whole number, not 2.5',
    ]);
    expect(check([{ ...base, cpus: '2' }]).errors[0]).toMatch(/cpus must be a whole number/);
  });

  it('refuses an image with a space in it', () => {
    expect(check([{ ...base, image: 'a b' }]).errors[0]).toMatch(/no spaces/);
  });

  it('refuses duplicate and malformed ids', () => {
    expect(check([base, base]).errors).toEqual(['profile "p": id is used twice']);
    expect(check([{ ...base, id: 'Has Space' }]).errors[0]).toMatch(/lower-case/);
  });

  it('keeps the good profiles when one is bad, for the app to offer', () => {
    const r = check([base, { ...base, id: 'q', cpus: 999 }]);
    expect(r.config.profiles.map((p) => p.id)).toEqual(['p']);
    expect(r.errors).toHaveLength(1);
  });

  it('refuses a document of the wrong shape', () => {
    expect(validateProfiles([]).errors[0]).toMatch(/must hold an object/);
    expect(validateProfiles({ profiles: {} }).errors).toEqual(['profiles.json: "profiles" must be a list']);
    expect(validateProfiles({ profiles: [], allow_custom: 'yes' }).errors[0]).toMatch(/allow_custom/);
    expect(validateProfiles({ profiles: [], extra: 1 }).errors[0]).toMatch(/unknown key "extra"/);
  });
});

describe('which kinds the Start form lists', () => {
  const config: ProfileConfig = {
    source: 'bundle',
    allowCustom: false,
    profiles: validateProfiles({
      profiles: [base, { ...base, id: 'd', type: 'desktop' }],
    }).config.profiles,
  };

  it('only what is offered and has something to choose', () => {
    expect(startableKinds(['jupyter', 'vscode', 'terminal'], config)).toEqual(['jupyter']);
    expect(startableKinds(['jupyter', 'desktop'], config)).toEqual(['jupyter', 'desktop']);
  });

  it('every offered kind, where Custom is allowed', () => {
    expect(startableKinds(['vscode', 'terminal'], { ...config, allowCustom: true })).toEqual([
      'vscode',
      'terminal',
    ]);
  });

  it('a desktop profile on a server with no desktops is simply not offered', () => {
    const { config: real } = validateProfiles(shipped);
    expect(startableKinds(['jupyter', 'vscode', 'terminal'], real)).not.toContain('desktop');
    expect(profilesFor('desktop', real).length).toBeGreaterThan(0);
  });
});

describe('the custom form', () => {
  const fields = { image: 'img', cpus: '4', memoryGB: '8', diskGB: '0.5', gpus: '1', submitLines: '' };

  it('turns GB into MB and keeps the rest', () => {
    expect(parseCustom('jupyter', fields)).toEqual({
      spec: { kind: 'jupyter', image: 'img', cpus: 4, memory_mb: 8192, disk_mb: 512, gpus: 1 },
    });
  });

  it('says what is wrong with each field, in words', () => {
    const r = parseCustom('jupyter', {
      image: 'a b',
      cpus: '',
      memoryGB: 'lots',
      diskGB: '5000',
      gpus: '1.5',
      submitLines: '',
    });
    expect(r.errors).toEqual({
      image: 'One image name, with no spaces.',
      cpus: 'Enter CPUs.',
      memoryGB: 'A number of GB, such as 8 or 0.5.',
      diskGB: 'Between 256 MB and 1024 GB.',
      gpus: 'GPUs must be a whole number.',
    });
  });

  it('sends extra submit lines trimmed, and none when blank', () => {
    expect(parseCustom('vscode', { ...fields, submitLines: '  +A = 1\n' }).spec).toMatchObject({
      submit_lines: '+A = 1',
    });
    expect(parseCustom('vscode', { ...fields, submitLines: ' \n ' }).spec).toMatchObject({
      submit_lines: undefined,
    });
  });

  it('ignores the image and GPUs for kinds that do not take them', () => {
    expect(parseCustom('terminal', { ...fields, image: 'not sent', gpus: '1' }).spec).toMatchObject({
      image: undefined,
      gpus: 1,
    });
    expect(parseCustom('desktop', { ...fields, gpus: 'x' }).spec).toMatchObject({ gpus: undefined });
  });

  it('starts from the first profile of the kind, else the server defaults', () => {
    const { config } = validateProfiles(shipped);
    expect(customDefaults('desktop', config)).toEqual({
      image: 'docker://hub.osg-htc.org/bbockelm_public/qgis-desktop-poc:20261214',
      cpus: '2',
      memoryGB: '8',
      diskGB: '29.3',
      gpus: '0',
      submitLines: '',
    });
    expect(customDefaults('vscode', { source: 'bundle', profiles: [], allowCustom: true })).toEqual({
      image: '',
      cpus: '1',
      memoryGB: '4',
      diskGB: '10',
      gpus: '0',
      submitLines: '',
    });
  });
});

describe('resources in words', () => {
  it('reads as a person would say it', () => {
    expect(formatMB(512)).toBe('512 MB');
    expect(formatMB(8192)).toBe('8 GB');
    expect(formatMB(30000)).toBe('29.3 GB');
    expect(resourceSummary({ cpus: 1, memory_mb: 1024, disk_mb: 2048 })).toBe(
      '1 CPU · 1 GB memory · 2 GB disk',
    );
    expect(resourceSummary({ cpus: 4, memory_mb: 16384, disk_mb: 20480, gpus: 1 })).toBe(
      '4 CPUs · 16 GB memory · 20 GB disk · 1 GPU',
    );
  });
});

describe("the server's profiles", () => {
  it('keeps what the server sets and leaves the rest absent', () => {
    expect(
      parseServerProfiles({ profiles: [{ id: 'jupyter_gpu', type: 'jupyter', label: 'GPU lab', gpus: 1 }] }),
    ).toEqual([
      {
        source: 'server',
        id: 'jupyter_gpu',
        type: 'jupyter',
        label: 'GPU lab',
        description: undefined,
        image: undefined,
        cpus: undefined,
        memory_mb: undefined,
        disk_mb: undefined,
        gpus: 1,
      },
    ]);
  });

  it('keeps the order it was given', () => {
    const ids = parseServerProfiles({
      profiles: [
        { id: 'b', type: 'terminal', label: 'B' },
        { id: 'a', type: 'jupyter', label: 'A' },
      ],
    }).map((p) => p.id);
    expect(ids).toEqual(['b', 'a']);
  });

  it('leaves out what it cannot offer, and tolerates fields it does not know', () => {
    const r = parseServerProfiles({
      profiles: [
        { id: 'r', type: 'rstudio', label: 'RStudio' },
        { id: 'n', type: 'jupyter' },
        { type: 'jupyter', label: 'No id' },
        'junk',
        { id: 'ok', type: 'vscode', label: 'OK', new_field: true, cpus: 'two' },
      ],
    });
    expect(r.map((p) => p.id)).toEqual(['ok']);
    expect(r[0].cpus).toBeUndefined();
  });

  it('reads a missing or malformed list as empty', () => {
    expect(parseServerProfiles({})).toEqual([]);
    expect(parseServerProfiles(null)).toEqual([]);
  });

  it('is launched by id alone; a bundled profile by its resources', () => {
    const [server] = parseServerProfiles({ profiles: [{ ...base, id: 'qgis', type: 'desktop', image: 'x' }] });
    expect(profileSpec(server)).toEqual({ kind: 'desktop', profile: 'qgis' });
    const [bundled] = check([{ ...base, image: 'img' }]).config.profiles;
    expect(profileSpec(bundled)).toEqual({
      kind: 'jupyter',
      image: 'img',
      cpus: 1,
      memory_mb: 1024,
      disk_mb: 1024,
      gpus: undefined,
      submit_lines: undefined,
    });
  });

  it('shows only the resources it sets', () => {
    expect(resourceSummary({ cpus: 2 })).toBe('2 CPUs');
    expect(resourceSummary({})).toBe('');
  });
});
