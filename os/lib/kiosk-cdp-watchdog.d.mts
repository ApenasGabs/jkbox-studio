export interface CdpTarget {
  type?: string;
  url?: string;
  title?: string;
  webSocketDebuggerUrl?: string;
}

export interface WatchdogConfig {
  cdpPort: number;
  kioskUrl: string;
  healthUrl: string;
  powerUrl?: string;
  intervalMs: number;
  threshold: number;
}

export function parseWatchdogArgs(argv: string[], env?: NodeJS.ProcessEnv): WatchdogConfig;
export function isKioskTabCandidate(target: unknown): target is CdpTarget;
export function selectKioskPage(targets: unknown, kioskUrl: string): CdpTarget | null;
export function isPageBroken(target: unknown): boolean;
export function derivePowerUrl(healthUrl: string): string;
export function isBackendInStandby(options?: {
  healthUrl?: string;
  powerUrl?: string;
  fetchFn?: typeof fetch;
}): Promise<boolean>;
export function isBackendHealthy(healthUrl: string, fetchFn?: typeof fetch): Promise<boolean>;
export function sendCdpNavigate(
  wsUrl: string,
  targetUrl: string,
  options?: { WebSocketImpl?: typeof WebSocket; timeoutMs?: number },
): Promise<boolean>;
export function createWatchdogState(options: {
  cdpPort: number;
  kioskUrl: string;
  healthUrl: string;
  powerUrl?: string;
  threshold?: number;
  fetchFn?: typeof fetch;
  navigateFn?: (wsUrl: string, targetUrl: string) => Promise<boolean>;
  log?: (msg: string) => void;
}): () => Promise<{
  action:
    | 'cdp_unavailable'
    | 'no_page'
    | 'healthy'
    | 'standby'
    | 'broken_pending'
    | 'backend_unhealthy'
    | 'healed'
    | 'heal_failed';
  consecutiveBroken?: number;
  previousUrl?: string;
  previousTitle?: string;
  error?: string;
}>;
export function runWatchdogLoop(config: WatchdogConfig): Promise<void>;
export function isMainModule(entryPath: string | undefined, moduleUrl?: string): boolean;
