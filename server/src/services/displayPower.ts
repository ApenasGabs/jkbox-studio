import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export type DisplayBackend = 'cec' | 'dpms' | 'none';
export type TvPowerState = 'on' | 'standby' | 'unknown';
export type DpmsState = 'on' | 'off' | 'unknown';
export type DisplayPowerAction = 'on' | 'off' | 'status';

export interface DisplayStatus {
  backend: DisplayBackend;
  tvPower: TvPowerState;
  dpms: DpmsState;
}

export interface KioskPowerStatus extends DisplayStatus {
  standby: boolean;
  lastError: string | null;
}

export type DisplayHelperRunner = (action: DisplayPowerAction) => Promise<string | void>;

export interface DisplayPowerOptions {
  displayHelper?: string | null;
  runDisplayHelper?: DisplayHelperRunner;
  log?: (msg: string) => void;
  execTimeoutMs?: number;
}

const DEFAULT_DISPLAY_STATUS: DisplayStatus = {
  backend: 'none',
  tvPower: 'unknown',
  dpms: 'unknown',
};

function normalizeBackend(value: unknown): DisplayBackend {
  return value === 'cec' || value === 'dpms' || value === 'none' ? value : 'none';
}

function normalizeTvPower(value: unknown): TvPowerState {
  return value === 'on' || value === 'standby' || value === 'unknown' ? value : 'unknown';
}

function normalizeDpms(value: unknown): DpmsState {
  return value === 'on' || value === 'off' || value === 'unknown' ? value : 'unknown';
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Safely invokes `os/jkbox-display.sh` (CEC + DPMS) without blocking audio playback
 * or crashing the server if hardware/X11 is unavailable.
 */
export class DisplayPowerService {
  private readonly displayHelper: string | null;
  private readonly runDisplayHelper?: DisplayHelperRunner;
  private readonly log: (msg: string) => void;
  private readonly execTimeoutMs: number;
  private _lastError: string | null = null;
  private powerSeq = 0;

  constructor(options: DisplayPowerOptions = {}) {
    this.displayHelper = options.displayHelper?.trim() || null;
    this.runDisplayHelper = options.runDisplayHelper;
    this.log = options.log ?? console.warn;
    this.execTimeoutMs = options.execTimeoutMs ?? 12_000;
  }

  get lastError(): string | null {
    return this._lastError;
  }

  private hasRunner(): boolean {
    if (this.runDisplayHelper) return true;
    return Boolean(this.displayHelper && fs.existsSync(this.displayHelper));
  }

  private async runAction(action: DisplayPowerAction): Promise<string> {
    if (this.runDisplayHelper) {
      const out = await this.runDisplayHelper(action);
      return typeof out === 'string' ? out : '';
    }
    if (!this.displayHelper || !fs.existsSync(this.displayHelper)) {
      return '';
    }
    const { stdout } = await execFileAsync('bash', [this.displayHelper, action], {
      timeout: this.execTimeoutMs,
      maxBuffer: 256 * 1024,
    });
    return stdout ?? '';
  }

  async setPower(target: 'on' | 'off'): Promise<boolean> {
    const seq = ++this.powerSeq;
    if (!this.hasRunner()) {
      return true;
    }
    try {
      await this.runAction(target);
      if (seq === this.powerSeq) {
        this._lastError = null;
      }
      return true;
    } catch (err) {
      const msg = errorMessage(err);
      if (seq === this.powerSeq) {
        this._lastError = msg;
      }
      this.log(`[display] falha ao executar jkbox-display.sh ${target}: ${msg}`);
      return false;
    }
  }

  async getStatus(): Promise<DisplayStatus> {
    if (!this.hasRunner()) {
      return { ...DEFAULT_DISPLAY_STATUS };
    }
    try {
      const stdout = (await this.runAction('status')).trim();
      if (!stdout) {
        return { ...DEFAULT_DISPLAY_STATUS };
      }
      const parsed = JSON.parse(stdout) as Record<string, unknown>;
      return {
        backend: normalizeBackend(parsed.backend),
        tvPower: normalizeTvPower(parsed.tvPower),
        dpms: normalizeDpms(parsed.dpms),
      };
    } catch (err) {
      const msg = errorMessage(err);
      this._lastError = msg;
      this.log(`[display] falha ao consultar jkbox-display.sh status: ${msg}`);
      return { ...DEFAULT_DISPLAY_STATUS };
    }
  }
}
