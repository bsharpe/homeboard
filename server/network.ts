import fs from 'node:fs/promises';
import path from 'node:path';
import type { NetworkDiagnosis, NetworkWatchdogStatus } from '../shared/types.js';
import { getDataDir } from './config.js';

const VALID_DIAGNOSES = new Set<NetworkDiagnosis>([
  'online',
  'dns_failed',
  'wan_down',
  'link_down',
]);

export function getNetworkStatusPath(): string {
  if (process.env.HOMEBOARD_NETWORK_STATUS_PATH) {
    return path.resolve(process.env.HOMEBOARD_NETWORK_STATUS_PATH);
  }
  return path.join(getDataDir(), 'network-status.json');
}

function asNullableString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function asNonNegativeInt(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : 0;
}

export function parseNetworkWatchdogStatus(raw: unknown): NetworkWatchdogStatus | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.online !== 'boolean') return null;

  const rawDiagnosis = typeof obj.diagnosis === 'string' ? obj.diagnosis : '';
  const diagnosis: NetworkDiagnosis = VALID_DIAGNOSES.has(rawDiagnosis as NetworkDiagnosis)
    ? (rawDiagnosis as NetworkDiagnosis)
    : obj.online
      ? 'online'
      : 'link_down';

  return {
    online: obj.online,
    diagnosis,
    recovering: typeof obj.recovering === 'boolean' ? obj.recovering : false,
    interface: asNullableString(obj.interface),
    consecutiveFailures: asNonNegativeInt(obj.consecutiveFailures),
    recoveryAttempts: asNonNegativeInt(obj.recoveryAttempts),
    lastAction: typeof obj.lastAction === 'string' && obj.lastAction.trim() ? obj.lastAction.trim() : 'none',
    lastActionAt: asNullableString(obj.lastActionAt),
    lastCheckAt: asNullableString(obj.lastCheckAt),
    lastOnlineAt: asNullableString(obj.lastOnlineAt),
    lastRecoveredAt: asNullableString(obj.lastRecoveredAt),
    rebootCount24h: asNonNegativeInt(obj.rebootCount24h),
  };
}

export async function readNetworkWatchdogStatus(
  statusFilePath = getNetworkStatusPath()
): Promise<NetworkWatchdogStatus | null> {
  try {
    const raw = await fs.readFile(statusFilePath, 'utf-8');
    const parsed: unknown = JSON.parse(raw);
    return parseNetworkWatchdogStatus(parsed);
  } catch {
    return null;
  }
}
