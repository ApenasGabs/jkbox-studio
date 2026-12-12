import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);
const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');
const DISPLAY_SCRIPT = path.join(REPO_ROOT, 'os', 'jkbox-display.sh');

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()!();
  }
});

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeExecutable(filePath: string, body: string): string {
  fs.writeFileSync(filePath, `#!/usr/bin/env bash\nset -euo pipefail\n${body}\n`, { mode: 0o755 });
  return filePath;
}

describe('os/jkbox-display.sh (#156 — HP 220 DPMS eDP-1 + backlight)', () => {
  it('supports dpms primary with sysfs card0-eDP-1/dpms, --dry-run, and real execution', async () => {
    const tmp = makeTempDir('jkbox-display-dpms-edp-');
    const emptyDev = path.join(tmp, 'dev');
    const drmDir = path.join(tmp, 'drm');
    const edpDir = path.join(drmDir, 'card0-eDP-1');
    const blDir = path.join(tmp, 'backlight-empty');
    fs.mkdirSync(emptyDev, { recursive: true });
    fs.mkdirSync(edpDir, { recursive: true });
    fs.mkdirSync(blDir, { recursive: true });

    const drmDpmsFile = path.join(edpDir, 'dpms');
    fs.writeFileSync(drmDpmsFile, 'On\n');
    const xsetLog = path.join(tmp, 'xset.log');

    const mockXset = writeExecutable(
      path.join(tmp, 'mock-xset'),
      `
if [ "\${1:-}" = "q" ]; then
  printf 'DPMS (Energy Star):\\n  DPMS is Enabled\\n  Monitor is On\\n'
  exit 0
fi
printf '%s\\n' "$*" >> "${xsetLog}"
`,
    );

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      DISPLAY: ':0',
      JKBOX_DEV_DIR: emptyDev,
      JKBOX_DRM_DIR: drmDir,
      JKBOX_BACKLIGHT_DIR: blDir,
      JKBOX_CEC_CTL_BIN: path.join(tmp, 'missing-cec-ctl'),
      JKBOX_CEC_CLIENT_BIN: path.join(tmp, 'missing-cec-client'),
      JKBOX_XSET_BIN: mockXset,
    };

    const dryOff = await execFileAsync('bash', [DISPLAY_SCRIPT, 'off', '--dry-run'], { env });
    expect(dryOff.stdout).toContain(`${mockXset} +dpms`);
    expect(dryOff.stdout).toContain(`${mockXset} dpms force off`);
    expect(dryOff.stdout).not.toContain('xrandr');
    expect(fs.existsSync(xsetLog)).toBe(false);

    const dryOn = await execFileAsync('bash', [DISPLAY_SCRIPT, 'on', '--dry-run'], { env });
    expect(dryOn.stdout).toContain(`${mockXset} dpms force on`);
    expect(dryOn.stdout).toContain(`${mockXset} s off -dpms`);

    const statusOn = await execFileAsync('bash', [DISPLAY_SCRIPT, 'status'], { env });
    expect(JSON.parse(statusOn.stdout)).toEqual({
      backend: 'dpms',
      panel: 'on',
      drm: 'On',
    });

    await execFileAsync('bash', [DISPLAY_SCRIPT, 'off'], { env });
    expect(fs.readFileSync(xsetLog, 'utf8')).toContain('dpms force off');

    fs.writeFileSync(drmDpmsFile, 'Off\n');
    const statusOff = await execFileAsync('bash', [DISPLAY_SCRIPT, 'status'], { env });
    expect(JSON.parse(statusOff.stdout)).toEqual({
      backend: 'dpms',
      panel: 'off',
      drm: 'Off',
    });

    await execFileAsync('bash', [DISPLAY_SCRIPT, 'on'], { env });
    expect(fs.readFileSync(xsetLog, 'utf8')).toContain('s off -dpms');
  });

  it('supports dpms+backlight when acpi_video0/bl_power is writable and ignores missing backlight safely', async () => {
    const tmp = makeTempDir('jkbox-display-backlight-');
    const emptyDev = path.join(tmp, 'dev');
    const drmDir = path.join(tmp, 'drm');
    const blAcpiDir = path.join(tmp, 'backlight', 'acpi_video0');
    fs.mkdirSync(emptyDev, { recursive: true });
    fs.mkdirSync(path.join(drmDir, 'card0-eDP-1'), { recursive: true });
    fs.mkdirSync(blAcpiDir, { recursive: true });

    fs.writeFileSync(path.join(drmDir, 'card0-eDP-1', 'dpms'), 'Off\n');
    const blPowerFile = path.join(blAcpiDir, 'bl_power');
    fs.writeFileSync(blPowerFile, '0\n', { mode: 0o644 });

    const xsetLog = path.join(tmp, 'xset.log');
    const mockXset = writeExecutable(
      path.join(tmp, 'mock-xset'),
      `
if [ "\${1:-}" = "q" ]; then
  printf 'DPMS (Energy Star):\\n  DPMS is Enabled\\n  Monitor is Off\\n'
  exit 0
fi
printf '%s\\n' "$*" >> "${xsetLog}"
`,
    );

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      DISPLAY: ':0',
      JKBOX_DEV_DIR: emptyDev,
      JKBOX_DRM_DIR: drmDir,
      JKBOX_BACKLIGHT_DIR: path.join(tmp, 'backlight'),
      JKBOX_CEC_CTL_BIN: path.join(tmp, 'missing-cec-ctl'),
      JKBOX_CEC_CLIENT_BIN: path.join(tmp, 'missing-cec-client'),
      JKBOX_XSET_BIN: mockXset,
    };

    const status = await execFileAsync('bash', [DISPLAY_SCRIPT, 'status'], { env });
    expect(JSON.parse(status.stdout)).toEqual({
      backend: 'dpms+backlight',
      panel: 'off',
      drm: 'Off',
    });

    const dryOff = await execFileAsync('bash', [DISPLAY_SCRIPT, 'off', '--dry-run'], { env });
    expect(dryOff.stdout).toContain(`> ${blPowerFile}`);
    expect(fs.readFileSync(blPowerFile, 'utf8').trim()).toBe('0');

    await execFileAsync('bash', [DISPLAY_SCRIPT, 'off'], { env });
    expect(fs.readFileSync(blPowerFile, 'utf8').trim()).toBe('1');

    await execFileAsync('bash', [DISPLAY_SCRIPT, 'on'], { env });
    expect(fs.readFileSync(blPowerFile, 'utf8').trim()).toBe('0');
  });

  it('falls back to xset q when sysfs drm is absent', async () => {
    const tmp = makeTempDir('jkbox-display-xset-fallback-');
    const emptyDev = path.join(tmp, 'dev');
    const emptyDrm = path.join(tmp, 'drm-empty');
    const emptyBl = path.join(tmp, 'bl-empty');
    fs.mkdirSync(emptyDev, { recursive: true });
    fs.mkdirSync(emptyDrm, { recursive: true });
    fs.mkdirSync(emptyBl, { recursive: true });

    const dpmsStateFile = path.join(tmp, 'dpms-state');
    fs.writeFileSync(dpmsStateFile, 'Monitor is Off');

    const mockXset = writeExecutable(
      path.join(tmp, 'mock-xset'),
      `
if [ "\${1:-}" = "q" ]; then
  printf 'DPMS (Energy Star):\\n  DPMS is Enabled\\n  %s\\n' "$(cat "${dpmsStateFile}")"
  exit 0
fi
`,
    );

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      DISPLAY: ':0',
      JKBOX_DEV_DIR: emptyDev,
      JKBOX_DRM_DIR: emptyDrm,
      JKBOX_BACKLIGHT_DIR: emptyBl,
      JKBOX_CEC_CTL_BIN: path.join(tmp, 'missing-cec-ctl'),
      JKBOX_CEC_CLIENT_BIN: path.join(tmp, 'missing-cec-client'),
      JKBOX_XSET_BIN: mockXset,
    };

    const statusOff = await execFileAsync('bash', [DISPLAY_SCRIPT, 'status'], { env });
    expect(JSON.parse(statusOff.stdout)).toEqual({
      backend: 'dpms',
      panel: 'off',
      drm: 'Off',
    });

    fs.writeFileSync(dpmsStateFile, 'Monitor is On');
    const statusOn = await execFileAsync('bash', [DISPLAY_SCRIPT, 'status'], { env });
    expect(JSON.parse(statusOn.stdout)).toEqual({
      backend: 'dpms',
      panel: 'on',
      drm: 'On',
    });
  });

  it('keeps CEC as optional detection/fallback when DPMS is unavailable and survives CEC timeouts', async () => {
    const tmp = makeTempDir('jkbox-display-cec-optional-');
    const devDir = path.join(tmp, 'dev');
    const emptyDrm = path.join(tmp, 'drm-empty');
    const emptyBl = path.join(tmp, 'bl-empty');
    fs.mkdirSync(devDir, { recursive: true });
    fs.mkdirSync(emptyDrm, { recursive: true });
    fs.mkdirSync(emptyBl, { recursive: true });
    fs.writeFileSync(path.join(devDir, 'cec0'), '');

    const cecLog = path.join(tmp, 'cec.log');
    const mockCecCtl = writeExecutable(
      path.join(tmp, 'mock-cec-ctl'),
      `
if printf '%s' "$*" | grep -q -- '--give-device-power-status'; then
  printf 'Power Status: standby (0x01)\\n'
  exit 0
fi
if [ "$#" -eq 2 ] && [ "$1" = "-d" ]; then
  printf 'Physical Address : 1.2.0.0\\n'
  exit 0
fi
printf '%s\\n' "$*" >> "${cecLog}"
`,
    );

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      DISPLAY: ':0',
      JKBOX_DEV_DIR: devDir,
      JKBOX_DRM_DIR: emptyDrm,
      JKBOX_BACKLIGHT_DIR: emptyBl,
      JKBOX_CEC_CTL_BIN: mockCecCtl,
      JKBOX_CEC_CLIENT_BIN: path.join(tmp, 'missing-cec-client'),
      JKBOX_XSET_BIN: path.join(tmp, 'missing-xset'),
    };

    const status = await execFileAsync('bash', [DISPLAY_SCRIPT, 'status'], { env });
    expect(JSON.parse(status.stdout)).toEqual({
      backend: 'cec',
      panel: 'off',
      drm: 'unknown',
    });

    await execFileAsync('bash', [DISPLAY_SCRIPT, 'off'], { env });
    await execFileAsync('bash', [DISPLAY_SCRIPT, 'on'], { env });
    expect(fs.readFileSync(cecLog, 'utf8')).toContain('--standby');
    expect(fs.readFileSync(cecLog, 'utf8')).toContain('--image-view-on');

    // Timeout resilience with cec-ctl returning 124
    const timeoutCecCtl = writeExecutable(path.join(tmp, 'timeout-cec-ctl'), 'exit 124');
    const xsetLog = path.join(tmp, 'xset-timeout.log');
    const mockXset = writeExecutable(
      path.join(tmp, 'mock-xset'),
      `printf '%s\\n' "$*" >> "${xsetLog}"`,
    );

    const timeoutRes = await execFileAsync('bash', [DISPLAY_SCRIPT, 'off'], {
      env: {
        ...env,
        JKBOX_CEC_CTL_BIN: timeoutCecCtl,
        JKBOX_XSET_BIN: mockXset,
      },
    });
    expect(timeoutRes.stderr).toContain('AVISO');
    expect(fs.readFileSync(xsetLog, 'utf8')).toContain('dpms force off');
  });

  it('supports none backend when neither DPMS nor CEC is available and rejects invalid args', async () => {
    const tmp = makeTempDir('jkbox-display-none-');
    const emptyDev = path.join(tmp, 'dev');
    const emptyDrm = path.join(tmp, 'drm-empty');
    const emptyBl = path.join(tmp, 'bl-empty');
    fs.mkdirSync(emptyDev, { recursive: true });
    fs.mkdirSync(emptyDrm, { recursive: true });
    fs.mkdirSync(emptyBl, { recursive: true });

    const noneEnv: NodeJS.ProcessEnv = {
      ...process.env,
      DISPLAY: ':0',
      JKBOX_DEV_DIR: emptyDev,
      JKBOX_DRM_DIR: emptyDrm,
      JKBOX_BACKLIGHT_DIR: emptyBl,
      JKBOX_CEC_CTL_BIN: path.join(tmp, 'missing-cec-ctl'),
      JKBOX_CEC_CLIENT_BIN: path.join(tmp, 'missing-cec-client'),
      JKBOX_XSET_BIN: path.join(tmp, 'missing-xset'),
    };

    const status = await execFileAsync('bash', [DISPLAY_SCRIPT, 'status'], { env: noneEnv });
    expect(JSON.parse(status.stdout)).toEqual({
      backend: 'none',
      panel: 'on',
      drm: 'unknown',
    });

    await expect(execFileAsync('bash', [DISPLAY_SCRIPT, 'off'], { env: noneEnv })).resolves.toBeDefined();
    await expect(execFileAsync('bash', [DISPLAY_SCRIPT, 'on'], { env: noneEnv })).resolves.toBeDefined();
    await expect(execFileAsync('bash', [DISPLAY_SCRIPT, 'invalid-action'], { env: noneEnv })).rejects.toThrow();
  });
});
