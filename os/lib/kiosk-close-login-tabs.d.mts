export interface LoginTabTarget {
  id?: string;
  type?: string;
  url?: string;
}

export function selectLoginTabIds(targets: ReadonlyArray<LoginTabTarget> | unknown): string[];
export function selectKioskTabId(targets: ReadonlyArray<LoginTabTarget> | unknown): string | null;
export function parseCdpPort(argv: string[], env?: Record<string, string | undefined>): number;
export function closeLoginTabs(options: { cdpPort: number; fetchFn?: typeof fetch; timeoutMs?: number }): Promise<number>;
export function isMainModule(entryPath: string | undefined, moduleUrl?: string): boolean;
