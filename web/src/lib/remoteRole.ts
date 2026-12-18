/** Main Controller (Host) vs Guest on `/remote`. */
export type RemoteRole = 'host' | 'guest';

/** Canonical 4-pillar Host settings tabs (shared between Kiosk Desktop & Remote Mobile/Desktop). */
export type HostPillarId = 'stage' | 'dj' | 'sources' | 'system';

/** Legacy tab aliases accepted for backwards compatibility. */
export type LegacyHostTab = 'player' | 'autodj' | 'music' | 'spotify' | 'library' | HostPillarId;

export type RemoteHostTab = HostPillarId;

export interface HostPillarMeta {
  id: HostPillarId;
  label: string;
  mobileLabel: string;
}

export const HOST_PILLARS: HostPillarMeta[] = [
  { id: 'stage', label: 'Palco & Festa', mobileLabel: 'Palco' },
  { id: 'dj', label: 'DJ & Acervo', mobileLabel: 'DJ' },
  { id: 'sources', label: 'Fontes', mobileLabel: 'Fontes' },
  { id: 'system', label: 'Acesso & Sistema', mobileLabel: 'Sistema' },
];

export const REMOTE_HOST_TABS = HOST_PILLARS;

/** Normalizes any legacy or canonical tab identifier to one of the 4 unified pillars. */
export function normalizeHostPillar(tab?: LegacyHostTab | null): HostPillarId {
  switch (tab) {
    case 'stage':
    case 'player':
      return 'stage';
    case 'dj':
    case 'autodj':
    case 'music':
      return 'dj';
    case 'sources':
    case 'spotify':
      return 'sources';
    case 'system':
    case 'library':
      return 'system';
    default:
      return 'stage';
  }
}

/**
 * Guests only search, request, vote, follow queue/lyrics and react. Host powers require a verified
 * PIN, unless the Host explicitly disabled the PIN (hostPinRequired=false). While the config is
 * still loading everybody is treated as a Guest, so Host controls never flash for guests.
 */
export function resolveRemoteRole(config: { hostPinRequired: boolean } | null, hostVerified: boolean): RemoteRole {
  if (!config) return 'guest';
  if (!config.hostPinRequired) return 'host';
  return hostVerified ? 'host' : 'guest';
}
