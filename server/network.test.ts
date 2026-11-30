import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { parseNetworkWatchdogStatus, readNetworkWatchdogStatus } from './network.js';

const execFileAsync = promisify(execFile);
const WATCHDOG_SCRIPT = path.resolve(process.cwd(), 'pi/net-watchdog.sh');

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'homeboard-net-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

interface MockWatchdogEnv {
  root: string;
  binDir: string;
  stateFile: string;
  statusJson: string;
  lockFile: string;
  logFile: string;
  run: (overrides?: Record<string, string>) => Promise<{ stdout: string; stderr: string }>;
  readLog: () => Promise<string[]>;
}

async function createMockWatchdogEnv(): Promise<MockWatchdogEnv> {
  const root = await makeTempDir();
  const binDir = path.join(root, 'bin');
  const stateDir = path.join(root, 'state');
  const stateFile = path.join(stateDir, 'net-watchdog.state');
  const statusJson = path.join(root, 'network-status.json');
  const lockFile = path.join(root, 'watchdog.lock');
  const logFile = path.join(root, 'calls.log');

  await fs.mkdir(binDir, { recursive: true });
  await fs.mkdir(stateDir, { recursive: true });

  const writeMock = async (name: string, body: string) => {
    const file = path.join(binDir, name);
    await fs.writeFile(file, `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });
  };

  await writeMock(
    'curl',
    `
echo "curl $*" >> "$MOCK_LOG"
if [[ "$*" == *"/api/refresh"* ]]; then
  exit 0
fi
if [[ "\${MOCK_HTTP_OK:-0}" == "1" ]]; then
  exit 0
fi
exit 28
`
  );

  await writeMock(
    'ping',
    `
echo "ping $*" >> "$MOCK_LOG"
target="\${@: -1}"
if [[ "$target" == "192.168.1.1" ]]; then
  [[ "\${MOCK_GW_OK:-0}" == "1" ]] && exit 0 || exit 1
fi
[[ "\${MOCK_IP_OK:-0}" == "1" ]] && exit 0 || exit 1
`
  );

  await writeMock(
    'ip',
    `
if [[ "$1" == "route" ]]; then
  if [[ -n "\${MOCK_GW:-}" ]]; then
    echo "default via \${MOCK_GW} dev wlan0"
  fi
  exit 0
fi
echo "ip $*" >> "$MOCK_LOG"
exit 0
`
  );

  await writeMock(
    'nmcli',
    `
if [[ "$*" == *"device status"* ]]; then
  if [[ "$*" == *"DEVICE,TYPE"* ]]; then
    echo "wlan0:wifi:disconnected"
  else
    echo "wlan0:\${MOCK_WIFI_STATE:-disconnected}"
  fi
  exit 0
fi
if [[ "$*" == *"connection show"* ]]; then
  echo "netplan-wlan0-Highway:802-11-wireless:yes"
  echo "tailscale0:tun:no"
  exit 0
fi
echo "nmcli $*" >> "$MOCK_LOG"
if [[ "$*" == "device connect wlan0" && "\${MOCK_NM_CONNECT_FAIL:-0}" == "1" ]]; then
  exit 4
fi
exit 0
`
  );

  await writeMock(
    'systemctl',
    `
if [[ "$1" == "is-active" ]]; then
  if [[ "$*" == *"NetworkManager"* ]]; then
    exit 0
  fi
  if [[ "$*" == *"systemd-resolved"* ]]; then
    [[ "\${MOCK_RESOLVED:-0}" == "1" ]] && exit 0 || exit 3
  fi
  exit 3
fi
echo "systemctl $*" >> "$MOCK_LOG"
exit 0
`
  );

  await writeMock('iw', `echo "iw $*" >> "$MOCK_LOG"\nexit 0`);
  await writeMock('rfkill', `echo "rfkill $*" >> "$MOCK_LOG"\nexit 0`);
  await writeMock('modprobe', `echo "modprobe $*" >> "$MOCK_LOG"\nexit 0`);
  await writeMock('logger', `exit 0`);

  const run = async (overrides: Record<string, string> = {}) => {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PATH: `${binDir}:/usr/bin:/bin`,
      MOCK_LOG: logFile,
      WATCHDOG_CONFIG_FILE: path.join(root, 'nonexistent.conf'),
      WATCHDOG_STATE_DIR: stateDir,
      WATCHDOG_STATE_FILE: stateFile,
      WATCHDOG_STATUS_JSON: statusJson,
      WATCHDOG_LOCK_FILE: lockFile,
      WATCHDOG_WIFI_IFACE: 'wlan0',
      WATCHDOG_ETH_IFACE: '',
      WATCHDOG_WIFI_MODULE: 'brcmfmac',
      RECOVERY_SETTLE_SEC: '0',
      SERVICE_SETTLE_SEC: '0',
      ACTION_PAUSE_SEC: '0',
      WATCHDOG_UPTIME_SEC: '3600',
      WATCHDOG_NOW_EPOCH: '1700000000',
      WATCHDOG_NOW_ISO: '2026-11-30T12:00:00Z',
      HOMEBOARD_URL: 'http://127.0.0.1:3000',
      ...overrides,
    };
    return execFileAsync('bash', [WATCHDOG_SCRIPT], { env });
  };

  const readLog = async () => {
    try {
      const text = await fs.readFile(logFile, 'utf-8');
      return text.trim().split('\n').filter(Boolean);
    } catch {
      return [];
    }
  };

  return { root, binDir, stateFile, statusJson, lockFile, logFile, run, readLog };
}

describe('network watchdog status reader', () => {
  it('returns null when status file is missing or malformed', async () => {
    const dir = await makeTempDir();
    expect(await readNetworkWatchdogStatus(path.join(dir, 'missing.json'))).toBeNull();

    const badPath = path.join(dir, 'bad.json');
    await fs.writeFile(badPath, '{not json', 'utf-8');
    expect(await readNetworkWatchdogStatus(badPath)).toBeNull();

    expect(parseNetworkWatchdogStatus({ diagnosis: 'online' })).toBeNull();
  });

  it('parses valid watchdog status payloads cleanly', async () => {
    const dir = await makeTempDir();
    const file = path.join(dir, 'network-status.json');
    await fs.writeFile(
      file,
      JSON.stringify({
        online: false,
        diagnosis: 'link_down',
        recovering: true,
        interface: 'wlan0',
        consecutiveFailures: 4,
        recoveryAttempts: 2,
        lastAction: 'radio_cycle',
        lastActionAt: '2026-11-30T12:04:00Z',
        lastCheckAt: '2026-11-30T12:04:10Z',
        lastOnlineAt: '2026-11-30T11:59:00Z',
        lastRecoveredAt: null,
        rebootCount24h: 0,
      }),
      'utf-8'
    );

    const status = await readNetworkWatchdogStatus(file);
    expect(status).toEqual({
      online: false,
      diagnosis: 'link_down',
      recovering: true,
      interface: 'wlan0',
      consecutiveFailures: 4,
      recoveryAttempts: 2,
      lastAction: 'radio_cycle',
      lastActionAt: '2026-11-30T12:04:00Z',
      lastCheckAt: '2026-11-30T12:04:10Z',
      lastOnlineAt: '2026-11-30T11:59:00Z',
      lastRecoveredAt: null,
      rebootCount24h: 0,
    });
  });
});

describe('pi/net-watchdog.sh', () => {
  it('records healthy online state without running recovery commands', async () => {
    const env = await createMockWatchdogEnv();
    await env.run({ MOCK_HTTP_OK: '1' });

    const status = await readNetworkWatchdogStatus(env.statusJson);
    expect(status?.online).toBe(true);
    expect(status?.diagnosis).toBe('online');
    expect(status?.consecutiveFailures).toBe(0);
    expect(status?.recovering).toBe(false);

    const calls = await env.readLog();
    expect(calls.some((line) => line.startsWith('nmcli '))).toBe(false);
    expect(calls.some((line) => line.startsWith('systemctl '))).toBe(false);
  });

  it('escalates through local recovery steps on link_down and triggers refresh when restored', async () => {
    const env = await createMockWatchdogEnv();

    // Failure 1: waits without bouncing interface (only disables Wi-Fi power save)
    await env.run({ MOCK_HTTP_OK: '0', MOCK_IP_OK: '0', MOCK_GW: '' });
    let status = await readNetworkWatchdogStatus(env.statusJson);
    expect(status?.online).toBe(false);
    expect(status?.diagnosis).toBe('link_down');
    expect(status?.consecutiveFailures).toBe(1);
    expect(status?.lastAction).toBe('none');
    expect(status?.recovering).toBe(false);

    // Failure 2: Level 1 wifi_reconnect
    await env.run({ MOCK_HTTP_OK: '0', MOCK_IP_OK: '0', MOCK_GW: '' });
    status = await readNetworkWatchdogStatus(env.statusJson);
    expect(status?.consecutiveFailures).toBe(2);
    expect(status?.lastAction).toBe('wifi_reconnect');
    expect(status?.recovering).toBe(true);

    // Failure 3 & 4: Level 2 radio_cycle
    await env.run({ MOCK_HTTP_OK: '0', MOCK_IP_OK: '0', MOCK_GW: '' });
    await env.run({ MOCK_HTTP_OK: '0', MOCK_IP_OK: '0', MOCK_GW: '' });
    status = await readNetworkWatchdogStatus(env.statusJson);
    expect(status?.consecutiveFailures).toBe(4);
    expect(status?.lastAction).toBe('radio_cycle');

    // Failure 5 & 6: Level 3 service_restart
    await env.run({ MOCK_HTTP_OK: '0', MOCK_IP_OK: '0', MOCK_GW: '' });
    await env.run({ MOCK_HTTP_OK: '0', MOCK_IP_OK: '0', MOCK_GW: '' });
    status = await readNetworkWatchdogStatus(env.statusJson);
    expect(status?.consecutiveFailures).toBe(6);
    expect(status?.lastAction).toBe('service_restart');

    // Failure 7, 8, 9: Level 4 driver_reload
    for (let i = 0; i < 3; i += 1) {
      await env.run({ MOCK_HTTP_OK: '0', MOCK_IP_OK: '0', MOCK_GW: '' });
    }
    status = await readNetworkWatchdogStatus(env.statusJson);
    expect(status?.consecutiveFailures).toBe(9);
    expect(status?.lastAction).toBe('driver_reload');

    const callsBeforeRecovery = await env.readLog();
    expect(callsBeforeRecovery).toContain('nmcli device connect wlan0');
    expect(callsBeforeRecovery).toContain('nmcli connection up netplan-wlan0-Highway ifname wlan0');
    expect(callsBeforeRecovery).toContain('nmcli radio wifi off');
    expect(callsBeforeRecovery).toContain('systemctl restart NetworkManager');
    expect(callsBeforeRecovery).toContain('modprobe -r brcmfmac');
    expect(callsBeforeRecovery).toContain('modprobe brcmfmac');

    // Connectivity returns: resets counters and calls /api/refresh
    await env.run({ MOCK_HTTP_OK: '1', WATCHDOG_NOW_EPOCH: '1700000600' });
    status = await readNetworkWatchdogStatus(env.statusJson);
    expect(status?.online).toBe(true);
    expect(status?.consecutiveFailures).toBe(0);
    expect(status?.recovering).toBe(false);
    expect(status?.lastRecoveredAt).not.toBeNull();

    const callsAfterRecovery = await env.readLog();
    expect(callsAfterRecovery.some((line) => line.includes('/api/refresh'))).toBe(true);
  });

  it('diagnoses dns_failed and runs dns_refresh when IP ping works', async () => {
    const env = await createMockWatchdogEnv();
    await env.run({ MOCK_HTTP_OK: '0', MOCK_IP_OK: '1', MOCK_RESOLVED: '1' });
    await env.run({ MOCK_HTTP_OK: '0', MOCK_IP_OK: '1', MOCK_RESOLVED: '1' });

    const status = await readNetworkWatchdogStatus(env.statusJson);
    expect(status?.diagnosis).toBe('dns_failed');
    expect(status?.lastAction).toBe('dns_refresh');

    const calls = await env.readLog();
    expect(calls).toContain('systemctl restart systemd-resolved');
    expect(calls).toContain('nmcli general reload dns-full');
  });

  it('explicitly brings up saved Wi-Fi profile when device connect fails (NetworkManager no-secrets block)', async () => {
    const env = await createMockWatchdogEnv();
    await env.run({ MOCK_HTTP_OK: '0', MOCK_IP_OK: '0', MOCK_NM_CONNECT_FAIL: '1' });
    await env.run({ MOCK_HTTP_OK: '0', MOCK_IP_OK: '0', MOCK_NM_CONNECT_FAIL: '1' });

    const calls = await env.readLog();
    expect(calls).toContain('nmcli device connect wlan0');
    expect(calls).toContain('nmcli connection up netplan-wlan0-Highway ifname wlan0');
  });

  it('never reloads driver or reboots during upstream wan_down (router reachable)', async () => {
    const env = await createMockWatchdogEnv();
    await fs.writeFile(
      env.stateFile,
      [
        'CONSECUTIVE_FAILURES=14',
        'RECOVERY_ATTEMPTS=3',
        "LAST_DIAGNOSIS='wan_down'",
        "LAST_ACTION='service_restart'",
        'LAST_ACTION_EPOCH=1699999500',
        'LAST_ONLINE_EPOCH=1699999000',
        'LAST_RECOVERED_EPOCH=0',
        "REBOOT_TIMESTAMPS=''",
      ].join('\n'),
      'utf-8'
    );

    await env.run({
      MOCK_HTTP_OK: '0',
      MOCK_IP_OK: '0',
      MOCK_GW: '192.168.1.1',
      MOCK_GW_OK: '1',
      ALLOW_REBOOT: '1',
      WATCHDOG_UPTIME_SEC: '7200',
    });

    const status = await readNetworkWatchdogStatus(env.statusJson);
    expect(status?.diagnosis).toBe('wan_down');
    expect(status?.rebootCount24h).toBe(0);
    expect(status?.recovering).toBe(false);

    const calls = await env.readLog();
    expect(calls).not.toContain('systemctl reboot');
    expect(calls).not.toContain('modprobe -r brcmfmac');
  });

  it('guards automatic reboot with uptime grace period, cooldown, and 24h cap', async () => {
    const env = await createMockWatchdogEnv();
    const seedFailures = async (extra: string[] = []) => {
      await fs.writeFile(
        env.stateFile,
        [
          'CONSECUTIVE_FAILURES=14',
          'RECOVERY_ATTEMPTS=4',
          "LAST_DIAGNOSIS='link_down'",
          "LAST_ACTION='driver_reload'",
          'LAST_ACTION_EPOCH=1699999500',
          'LAST_ONLINE_EPOCH=1699999000',
          'LAST_RECOVERED_EPOCH=0',
          ...extra,
        ].join('\n'),
        'utf-8'
      );
    };

    // Blocked by boot grace period (uptime < 900s)
    await seedFailures(["REBOOT_TIMESTAMPS=''"]);
    await env.run({
      MOCK_HTTP_OK: '0',
      MOCK_IP_OK: '0',
      WATCHDOG_UPTIME_SEC: '300',
      ALLOW_REBOOT: '1',
    });
    expect(await env.readLog()).not.toContain('systemctl reboot');

    // Blocked by 24h cap (3 reboots already)
    await seedFailures(["REBOOT_TIMESTAMPS='1699970000 1699980000 1699990000'"]);
    await env.run({
      MOCK_HTTP_OK: '0',
      MOCK_IP_OK: '0',
      WATCHDOG_UPTIME_SEC: '7200',
      WATCHDOG_NOW_EPOCH: '1700000000',
      ALLOW_REBOOT: '1',
    });
    expect(await env.readLog()).not.toContain('systemctl reboot');

    // Allowed when link_down, uptime >= 900s, outside cooldown, under cap
    await seedFailures(["REBOOT_TIMESTAMPS=''"]);
    await env.run({
      MOCK_HTTP_OK: '0',
      MOCK_IP_OK: '0',
      WATCHDOG_UPTIME_SEC: '7200',
      WATCHDOG_NOW_EPOCH: '1700000000',
      ALLOW_REBOOT: '1',
    });
    const status = await readNetworkWatchdogStatus(env.statusJson);
    expect(status?.lastAction).toBe('reboot');
    expect(status?.rebootCount24h).toBe(1);
    expect(await env.readLog()).toContain('systemctl reboot');
  });
});
