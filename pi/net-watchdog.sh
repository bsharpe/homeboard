#!/usr/bin/env bash
# Homeboard Raspberry Pi Local Network Watchdog & Self-Healing Script
#
# Checks internet connectivity, diagnoses the failure layer (DNS vs WAN vs local link),
# runs an escalating local recovery ladder, writes a JSON status file for Homeboard,
# and triggers POST /api/refresh immediately when connectivity is restored.
#
# Optional overrides can be placed in /etc/default/homeboard-net-watchdog.

set -uo pipefail

# Ensure sbin directories are in PATH (iw, rfkill, modprobe live in /usr/sbin on Debian/RPi OS)
export PATH="${PATH:-/usr/bin:/bin}:/usr/local/sbin:/usr/sbin:/sbin"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="${HOMEBOARD_APP_DIR:-$(cd "${SCRIPT_DIR}/.." && pwd)}"

# Load optional system configuration
CONFIG_FILE="${WATCHDOG_CONFIG_FILE:-/etc/default/homeboard-net-watchdog}"
if [[ -f "$CONFIG_FILE" ]]; then
  # shellcheck disable=SC1090
  source "$CONFIG_FILE"
fi

# Configurable parameters (with sensible defaults for unattended wall displays)
HOMEBOARD_URL="${HOMEBOARD_URL:-http://127.0.0.1:3000}"
STATE_DIR="${WATCHDOG_STATE_DIR:-/var/lib/homeboard}"
STATE_FILE="${WATCHDOG_STATE_FILE:-${STATE_DIR}/net-watchdog.state}"
STATUS_JSON="${WATCHDOG_STATUS_JSON:-${APP_DIR}/data/network-status.json}"
STATUS_OWNER="${WATCHDOG_STATUS_OWNER:-}"
LOCK_FILE="${WATCHDOG_LOCK_FILE:-/run/homeboard-net-watchdog.lock}"

HTTP_TARGETS="${WATCHDOG_HTTP_TARGETS:-https://connectivitycheck.gstatic.com/generate_204 https://cloudflare.com/cdn-cgi/trace}"
PING_TARGETS="${WATCHDOG_PING_TARGETS:-1.1.1.1 8.8.8.8}"
WIFI_IFACE="${WATCHDOG_WIFI_IFACE:-}"
ETH_IFACE="${WATCHDOG_ETH_IFACE:-}"

ALLOW_REBOOT="${ALLOW_REBOOT:-1}"
REBOOT_MIN_UPTIME_SEC="${REBOOT_MIN_UPTIME_SEC:-900}"     # 15 min boot grace period
REBOOT_COOLDOWN_SEC="${REBOOT_COOLDOWN_SEC:-7200}"        # 2 hours between reboots
REBOOT_MAX_24H="${REBOOT_MAX_24H:-3}"                     # Max 3 reboots per 24h
RECOVERY_SETTLE_SEC="${RECOVERY_SETTLE_SEC:-10}"          # Wait after soft reconnect
SERVICE_SETTLE_SEC="${SERVICE_SETTLE_SEC:-15}"            # Wait after service restart
ACTION_PAUSE_SEC="${ACTION_PAUSE_SEC:-}"                  # Optional override for intra-step sleeps (e.g. 0 in tests)
RECONNECT_RETRY_MOD="${RECONNECT_RETRY_MOD:-10}"          # Retry soft reconnect every N checks during long outage

DRY_RUN=0
SHOW_STATUS=0
FORCE_ACTION=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    --status)
      SHOW_STATUS=1
      shift
      ;;
    --force-action)
      FORCE_ACTION="${2:-}"
      shift 2
      ;;
    -h|--help)
      cat <<'EOF'
Usage: net-watchdog.sh [--dry-run] [--status] [--force-action <action>]

Options:
  --dry-run                Log recovery actions without modifying network interfaces or rebooting
  --status                 Print current network-status.json and exit
  --force-action <action>  Run a specific recovery action (dns_refresh|wifi_reconnect|radio_cycle|service_restart|driver_reload)
EOF
      exit 0
      ;;
    *)
      echo "[net-watchdog] Unknown option: $1" >&2
      exit 2
      ;;
  esac
done

if [[ "$SHOW_STATUS" -eq 1 ]]; then
  if [[ -f "$STATUS_JSON" ]]; then
    cat "$STATUS_JSON"
  else
    echo '{"error":"No status file written yet"}'
  fi
  exit 0
fi

log() {
  local level="$1"
  shift
  local msg="$*"
  echo "[net-watchdog] [${level}] ${msg}"
  if command -v logger >/dev/null 2>&1 && [[ "$DRY_RUN" -eq 0 ]]; then
    logger -t homeboard-net-watchdog -p "daemon.${level}" -- "$msg" 2>/dev/null || true
  fi
}

now_epoch() {
  if [[ -n "${WATCHDOG_NOW_EPOCH:-}" ]]; then
    echo "$WATCHDOG_NOW_EPOCH"
  else
    date +%s
  fi
}

now_iso() {
  if [[ -n "${WATCHDOG_NOW_ISO:-}" ]]; then
    echo "$WATCHDOG_NOW_ISO"
  else
    date -u +"%Y-%m-%dT%H:%M:%SZ"
  fi
}

epoch_to_iso() {
  local ep="${1:-0}"
  if [[ -z "$ep" || "$ep" -le 0 ]]; then
    echo ""
    return
  fi
  date -u -d "@${ep}" +"%Y-%m-%dT%H:%M:%SZ" 2>/dev/null \
    || date -u -r "${ep}" +"%Y-%m-%dT%H:%M:%SZ" 2>/dev/null \
    || echo ""
}

get_uptime_seconds() {
  if [[ -n "${WATCHDOG_UPTIME_SEC:-}" ]]; then
    echo "$WATCHDOG_UPTIME_SEC"
    return
  fi
  if [[ -r /proc/uptime ]]; then
    awk '{print int($1)}' /proc/uptime
  else
    echo 3600
  fi
}

json_escape() {
  local s="${1:-}"
  s="${s//\\/\\\\}"
  s="${s//\"/\\\"}"
  s="${s//$'\n'/ }"
  s="${s//$'\r'/ }"
  printf '%s' "$s"
}

json_string_or_null() {
  local val="${1:-}"
  if [[ -z "$val" ]]; then
    printf 'null'
  else
    printf '"%s"' "$(json_escape "$val")"
  fi
}

run_cmd() {
  if [[ "$DRY_RUN" -eq 1 ]]; then
    log info "[dry-run] Would run: $*"
    return 0
  fi
  "$@"
}

pause_sec() {
  local seconds="${ACTION_PAUSE_SEC:-$1}"
  if [[ "$DRY_RUN" -eq 0 ]] && [[ "$seconds" -gt 0 ]]; then
    sleep "$seconds"
  fi
}

# Prevent overlapping runs
acquire_lock() {
  local lock_dir
  lock_dir="$(dirname "$LOCK_FILE")"
  mkdir -p "$lock_dir" 2>/dev/null || return 0
  if command -v flock >/dev/null 2>&1; then
    exec 9>"$LOCK_FILE"
    if ! flock -n 9; then
      log info "Another watchdog instance is already running; skipping."
      exit 0
    fi
  fi
}

# Detect network interfaces
detect_wifi_iface() {
  if [[ -n "$WIFI_IFACE" ]]; then
    echo "$WIFI_IFACE"
    return
  fi
  local iface_path
  for iface_path in /sys/class/net/*/wireless; do
    if [[ -d "$iface_path" ]]; then
      basename "$(dirname "$iface_path")"
      return
    fi
  done
  if command -v nmcli >/dev/null 2>&1; then
    nmcli -t -f DEVICE,TYPE device status 2>/dev/null | awk -F: '$2=="wifi"{print $1; exit}'
  fi
}

detect_eth_iface() {
  if [[ -n "$ETH_IFACE" ]]; then
    echo "$ETH_IFACE"
    return
  fi
  if command -v nmcli >/dev/null 2>&1; then
    local nm_eth
    nm_eth="$(nmcli -t -f DEVICE,TYPE,STATE device status 2>/dev/null | awk -F: '$2=="ethernet" && $3!="unavailable"{print $1; exit}')"
    if [[ -n "$nm_eth" ]]; then
      echo "$nm_eth"
      return
    fi
  fi
  local dev
  for dev in eth0 end0 enp1s0; do
    if [[ -d "/sys/class/net/${dev}" ]]; then
      local carrier
      carrier="$(cat "/sys/class/net/${dev}/carrier" 2>/dev/null || echo 0)"
      if [[ "$carrier" == "1" ]]; then
        echo "$dev"
        return
      fi
    fi
  done
}

detect_default_gateway() {
  if command -v ip >/dev/null 2>&1; then
    ip route show default 2>/dev/null | awk '/default/ {print $3; exit}'
  fi
}

detect_wifi_module() {
  local iface="$1"
  if [[ -n "${WATCHDOG_WIFI_MODULE:-}" ]]; then
    echo "$WATCHDOG_WIFI_MODULE"
    return
  fi
  if [[ -z "$iface" ]]; then
    return
  fi
  local mod_link="/sys/class/net/${iface}/device/driver/module"
  if [[ -L "$mod_link" ]]; then
    basename "$(readlink -f "$mod_link")"
  fi
}

uses_network_manager() {
  command -v nmcli >/dev/null 2>&1 && systemctl is-active --quiet NetworkManager 2>/dev/null
}

# Bring up Wi-Fi via NetworkManager, explicitly trying saved autoconnect profiles.
# Why: When a router reboots mid-4-way-handshake on a headless Pi, NetworkManager can
# fail with 'no-secrets' and permanently block autoconnect for the profile. Calling
# `nmcli connection up <name>` clears that block immediately.
nm_reconnect_wifi() {
  local wifi="$1"
  if [[ -z "$wifi" ]]; then
    return
  fi

  run_cmd nmcli device wifi rescan ifname "$wifi" >/dev/null 2>&1 || true

  if run_cmd nmcli device connect "$wifi" >/dev/null 2>&1; then
    local state
    state="$(nmcli -t -f DEVICE,STATE device status 2>/dev/null | awk -F: -v dev="$wifi" '$1==dev {print $2; exit}')"
    if [[ "$state" == "connected" ]]; then
      return 0
    fi
  fi

  local conn
  while IFS= read -r conn; do
    [[ -z "$conn" ]] && continue
    log info "Explicitly activating saved Wi-Fi profile '${conn}' on ${wifi}"
    if run_cmd nmcli connection up "$conn" ifname "$wifi" >/dev/null 2>&1; then
      return 0
    fi
  done < <(nmcli -t -f NAME,TYPE,AUTOCONNECT connection show 2>/dev/null | awk -F: '$2=="802-11-wireless" && $3=="yes" {print $1}')
}

# Connectivity probes
check_http_internet() {
  local url
  for url in $HTTP_TARGETS; do
    if curl -fsS -o /dev/null --max-time 6 --connect-timeout 4 "$url" >/dev/null 2>&1; then
      return 0
    fi
  done
  return 1
}

check_ip_ping() {
  local target
  for target in $PING_TARGETS; do
    if ping -c 1 -W 3 "$target" >/dev/null 2>&1; then
      return 0
    fi
  done
  return 1
}

check_gateway_ping() {
  local gw="$1"
  if [[ -z "$gw" ]]; then
    return 1
  fi
  ping -c 1 -W 2 "$gw" >/dev/null 2>&1
}

diagnose_connectivity() {
  if check_http_internet; then
    echo "online"
    return 0
  fi

  if check_ip_ping; then
    echo "dns_failed"
    return 1
  fi

  local gw
  gw="$(detect_default_gateway)"
  if [[ -n "$gw" ]] && check_gateway_ping "$gw"; then
    echo "wan_down"
    return 1
  fi

  echo "link_down"
  return 1
}

# Keep Wi-Fi power saving disabled (non-disruptive)
disable_wifi_powersave() {
  local wifi="$1"
  if [[ -n "$wifi" ]] && command -v iw >/dev/null 2>&1; then
    run_cmd iw dev "$wifi" set power_save off >/dev/null 2>&1 || true
  fi
}

# Recovery Actions
action_dns_refresh() {
  local active_iface="$1"
  log warning "Running Level 1 recovery (dns_refresh) on ${active_iface:-system}"
  if systemctl is-active --quiet systemd-resolved 2>/dev/null; then
    run_cmd systemctl restart systemd-resolved 2>/dev/null || true
  fi
  if uses_network_manager; then
    run_cmd nmcli general reload dns-full >/dev/null 2>&1 || true
    if [[ -n "$active_iface" ]]; then
      run_cmd nmcli device reapply "$active_iface" >/dev/null 2>&1 || true
    fi
  elif command -v dhcpcd >/dev/null 2>&1 && [[ -n "$active_iface" ]]; then
    run_cmd dhcpcd -n "$active_iface" >/dev/null 2>&1 || true
  fi
}

action_wifi_reconnect() {
  local wifi="$1"
  local eth="$2"
  log warning "Running Level 1 recovery (wifi_reconnect) wifi=${wifi:-none} eth=${eth:-none}"

  if [[ -n "$wifi" ]]; then
    if command -v rfkill >/dev/null 2>&1; then
      run_cmd rfkill unblock wifi >/dev/null 2>&1 || true
    fi
    disable_wifi_powersave "$wifi"
  fi

  if uses_network_manager; then
    if [[ -n "$eth" ]]; then
      run_cmd nmcli device connect "$eth" >/dev/null 2>&1 || true
    fi
    if [[ -n "$wifi" ]]; then
      nm_reconnect_wifi "$wifi"
    fi
  else
    if [[ -n "$wifi" ]] && command -v wpa_cli >/dev/null 2>&1; then
      run_cmd wpa_cli -i "$wifi" reconfigure >/dev/null 2>&1 || true
      run_cmd wpa_cli -i "$wifi" reassociate >/dev/null 2>&1 || true
    fi
    if command -v dhcpcd >/dev/null 2>&1; then
      local target_iface="${eth:-$wifi}"
      if [[ -n "$target_iface" ]]; then
        run_cmd dhcpcd -n "$target_iface" >/dev/null 2>&1 || true
      fi
    fi
  fi
}

action_radio_cycle() {
  local wifi="$1"
  local eth="$2"
  log warning "Running Level 2 recovery (radio_cycle) wifi=${wifi:-none} eth=${eth:-none}"

  if uses_network_manager; then
    if [[ -n "$wifi" ]]; then
      run_cmd nmcli radio wifi off >/dev/null 2>&1 || true
      pause_sec 3
      if command -v rfkill >/dev/null 2>&1; then
        run_cmd rfkill unblock wifi >/dev/null 2>&1 || true
      fi
      run_cmd nmcli radio wifi on >/dev/null 2>&1 || true
      pause_sec 3
      disable_wifi_powersave "$wifi"
      nm_reconnect_wifi "$wifi"
    elif [[ -n "$eth" ]]; then
      run_cmd nmcli device disconnect "$eth" >/dev/null 2>&1 || true
      pause_sec 2
      run_cmd nmcli device connect "$eth" >/dev/null 2>&1 || true
    fi
  else
    local target_iface="${wifi:-$eth}"
    if [[ -n "$target_iface" ]] && command -v ip >/dev/null 2>&1; then
      run_cmd ip link set "$target_iface" down >/dev/null 2>&1 || true
      pause_sec 3
      run_cmd ip link set "$target_iface" up >/dev/null 2>&1 || true
      pause_sec 2
    fi
    if [[ -n "$wifi" ]]; then
      disable_wifi_powersave "$wifi"
      if command -v wpa_cli >/dev/null 2>&1; then
        run_cmd wpa_cli -i "$wifi" reconfigure >/dev/null 2>&1 || true
      fi
    fi
    if command -v dhcpcd >/dev/null 2>&1 && [[ -n "$target_iface" ]]; then
      run_cmd dhcpcd -k "$target_iface" >/dev/null 2>&1 || true
      run_cmd dhcpcd "$target_iface" >/dev/null 2>&1 || true
    fi
  fi
}

action_service_restart() {
  local wifi="$1"
  log warning "Running Level 3 recovery (service_restart)"

  if uses_network_manager; then
    run_cmd systemctl restart NetworkManager >/dev/null 2>&1 || true
  else
    if systemctl list-unit-files 2>/dev/null | grep -q '^wpa_supplicant'; then
      run_cmd systemctl restart wpa_supplicant >/dev/null 2>&1 || true
    fi
    if systemctl list-unit-files 2>/dev/null | grep -q '^dhcpcd'; then
      run_cmd systemctl restart dhcpcd >/dev/null 2>&1 || true
    elif systemctl list-unit-files 2>/dev/null | grep -q '^networking'; then
      run_cmd systemctl restart networking >/dev/null 2>&1 || true
    fi
  fi

  if systemctl is-active --quiet systemd-resolved 2>/dev/null; then
    run_cmd systemctl restart systemd-resolved >/dev/null 2>&1 || true
  fi

  pause_sec 3
  disable_wifi_powersave "$wifi"
}

action_driver_reload() {
  local wifi="$1"
  local module
  module="$(detect_wifi_module "$wifi")"
  if [[ -z "$module" ]]; then
    log warning "Level 4 recovery (driver_reload): could not detect kernel module for ${wifi:-none}; falling back to service_restart"
    action_service_restart "$wifi"
    return
  fi

  log warning "Running Level 4 recovery (driver_reload) module=${module} iface=${wifi}"
  if command -v modprobe >/dev/null 2>&1; then
    run_cmd modprobe -r "$module" >/dev/null 2>&1 || true
    pause_sec 3
    run_cmd modprobe "$module" >/dev/null 2>&1 || true
    pause_sec 4
  fi
  action_service_restart "$wifi"
}

notify_homeboard_refresh() {
  if [[ -z "$HOMEBOARD_URL" ]]; then
    return
  fi
  if run_cmd curl -fsS -X POST --max-time 10 "${HOMEBOARD_URL%/}/api/refresh" >/dev/null 2>&1; then
    log info "Triggered Homeboard refresh (${HOMEBOARD_URL%/}/api/refresh)"
  else
    log warning "Could not trigger Homeboard refresh at ${HOMEBOARD_URL%/}/api/refresh"
  fi
}

# State persistence (simple key=value shell file, zero external deps)
CONSECUTIVE_FAILURES=0
RECOVERY_ATTEMPTS=0
LAST_DIAGNOSIS="online"
LAST_ACTION="none"
LAST_ACTION_EPOCH=0
LAST_ONLINE_EPOCH=0
LAST_RECOVERED_EPOCH=0
REBOOT_TIMESTAMPS=""

load_state() {
  if [[ -f "$STATE_FILE" ]]; then
    # shellcheck disable=SC1090
    source "$STATE_FILE" 2>/dev/null || true
  fi
  CONSECUTIVE_FAILURES="${CONSECUTIVE_FAILURES:-0}"
  RECOVERY_ATTEMPTS="${RECOVERY_ATTEMPTS:-0}"
  LAST_DIAGNOSIS="${LAST_DIAGNOSIS:-online}"
  LAST_ACTION="${LAST_ACTION:-none}"
  LAST_ACTION_EPOCH="${LAST_ACTION_EPOCH:-0}"
  LAST_ONLINE_EPOCH="${LAST_ONLINE_EPOCH:-0}"
  LAST_RECOVERED_EPOCH="${LAST_RECOVERED_EPOCH:-0}"
  REBOOT_TIMESTAMPS="${REBOOT_TIMESTAMPS:-}"
}

prune_reboot_timestamps() {
  local now="$1"
  local cutoff=$((now - 86400))
  local kept=""
  local ts
  for ts in $REBOOT_TIMESTAMPS; do
    if [[ "$ts" =~ ^[0-9]+$ ]] && [[ "$ts" -ge "$cutoff" ]]; then
      kept="${kept:+${kept} }${ts}"
    fi
  done
  REBOOT_TIMESTAMPS="$kept"
}

count_reboots_24h() {
  local count=0
  local ts
  for ts in $REBOOT_TIMESTAMPS; do
    if [[ "$ts" =~ ^[0-9]+$ ]]; then
      count=$((count + 1))
    fi
  done
  echo "$count"
}

last_reboot_epoch() {
  local latest=0
  local ts
  for ts in $REBOOT_TIMESTAMPS; do
    if [[ "$ts" =~ ^[0-9]+$ ]] && [[ "$ts" -gt "$latest" ]]; then
      latest="$ts"
    fi
  done
  echo "$latest"
}

save_state() {
  mkdir -p "$(dirname "$STATE_FILE")" 2>/dev/null || true
  local tmp="${STATE_FILE}.tmp.$$"
  cat > "$tmp" <<EOF
CONSECUTIVE_FAILURES=${CONSECUTIVE_FAILURES}
RECOVERY_ATTEMPTS=${RECOVERY_ATTEMPTS}
LAST_DIAGNOSIS='${LAST_DIAGNOSIS}'
LAST_ACTION='${LAST_ACTION}'
LAST_ACTION_EPOCH=${LAST_ACTION_EPOCH}
LAST_ONLINE_EPOCH=${LAST_ONLINE_EPOCH}
LAST_RECOVERED_EPOCH=${LAST_RECOVERED_EPOCH}
REBOOT_TIMESTAMPS='${REBOOT_TIMESTAMPS}'
EOF
  mv "$tmp" "$STATE_FILE"
}

write_status_json() {
  local online_bool="$1"
  local diagnosis="$2"
  local iface="$3"
  local recovering_bool="$4"
  local now_ts="$5"
  local checked_iso="$6"

  prune_reboot_timestamps "$now_ts"
  local reboots_24h
  reboots_24h="$(count_reboots_24h)"

  local last_online_iso last_action_iso last_recovered_iso
  last_online_iso="$(epoch_to_iso "$LAST_ONLINE_EPOCH")"
  last_action_iso="$(epoch_to_iso "$LAST_ACTION_EPOCH")"
  last_recovered_iso="$(epoch_to_iso "$LAST_RECOVERED_EPOCH")"

  mkdir -p "$(dirname "$STATUS_JSON")" 2>/dev/null || return 0
  local tmp="${STATUS_JSON}.tmp.$$"
  cat > "$tmp" <<EOF
{
  "online": ${online_bool},
  "diagnosis": $(json_string_or_null "$diagnosis"),
  "recovering": ${recovering_bool},
  "interface": $(json_string_or_null "$iface"),
  "consecutiveFailures": ${CONSECUTIVE_FAILURES},
  "recoveryAttempts": ${RECOVERY_ATTEMPTS},
  "lastAction": $(json_string_or_null "$LAST_ACTION"),
  "lastActionAt": $(json_string_or_null "$last_action_iso"),
  "lastCheckAt": $(json_string_or_null "$checked_iso"),
  "lastOnlineAt": $(json_string_or_null "$last_online_iso"),
  "lastRecoveredAt": $(json_string_or_null "$last_recovered_iso"),
  "rebootCount24h": ${reboots_24h}
}
EOF
  chmod 644 "$tmp" 2>/dev/null || true
  if [[ -n "$STATUS_OWNER" ]] && [[ "$(id -u)" -eq 0 ]]; then
    chown "$STATUS_OWNER" "$tmp" 2>/dev/null || true
  fi
  mv "$tmp" "$STATUS_JSON"
}

can_safe_reboot() {
  local now="$1"
  local diagnosis="$2"

  if [[ "$ALLOW_REBOOT" != "1" ]]; then
    log info "Reboot skipped: ALLOW_REBOOT is disabled"
    return 1
  fi

  # Never reboot when the router/gateway is reachable — that's an upstream ISP outage
  if [[ "$diagnosis" == "wan_down" ]]; then
    log info "Reboot skipped: local gateway is reachable (upstream WAN/ISP outage)"
    return 1
  fi

  local uptime_sec
  uptime_sec="$(get_uptime_seconds)"
  if [[ "$uptime_sec" -lt "$REBOOT_MIN_UPTIME_SEC" ]]; then
    log info "Reboot skipped: system uptime (${uptime_sec}s) is below grace period (${REBOOT_MIN_UPTIME_SEC}s)"
    return 1
  fi

  prune_reboot_timestamps "$now"
  local reboots_24h
  reboots_24h="$(count_reboots_24h)"
  if [[ "$reboots_24h" -ge "$REBOOT_MAX_24H" ]]; then
    log warning "Reboot skipped: reached 24h reboot cap (${reboots_24h}/${REBOOT_MAX_24H})"
    return 1
  fi

  local last_rb
  last_rb="$(last_reboot_epoch)"
  if [[ "$last_rb" -gt 0 ]] && [[ $((now - last_rb)) -lt "$REBOOT_COOLDOWN_SEC" ]]; then
    log info "Reboot skipped: within cooldown window ($((now - last_rb))s < ${REBOOT_COOLDOWN_SEC}s)"
    return 1
  fi

  return 0
}

main() {
  acquire_lock
  load_state

  local now checked_iso wifi eth primary_iface
  now="$(now_epoch)"
  checked_iso="$(now_iso)"
  wifi="$(detect_wifi_iface)"
  eth="$(detect_eth_iface)"
  primary_iface="${eth:-$wifi}"

  # Handle manual forced recovery action
  if [[ -n "$FORCE_ACTION" ]]; then
    case "$FORCE_ACTION" in
      dns_refresh) action_dns_refresh "$primary_iface" ;;
      wifi_reconnect) action_wifi_reconnect "$wifi" "$eth" ;;
      radio_cycle) action_radio_cycle "$wifi" "$eth" ;;
      service_restart) action_service_restart "$wifi" ;;
      driver_reload) action_driver_reload "$wifi" ;;
      *)
        log err "Unknown --force-action: ${FORCE_ACTION}"
        exit 2
        ;;
    esac
    exit 0
  fi

  local diagnosis
  diagnosis="$(diagnose_connectivity)"

  if [[ "$diagnosis" == "online" ]]; then
    local was_offline=0
    if [[ "$CONSECUTIVE_FAILURES" -gt 0 ]]; then
      was_offline=1
      log info "Internet connectivity restored after ${CONSECUTIVE_FAILURES} failed check(s) (last action: ${LAST_ACTION})"
      LAST_RECOVERED_EPOCH="$now"
    fi
    CONSECUTIVE_FAILURES=0
    RECOVERY_ATTEMPTS=0
    LAST_DIAGNOSIS="online"
    LAST_ONLINE_EPOCH="$now"

    save_state
    write_status_json "true" "online" "$primary_iface" "false" "$now" "$checked_iso"

    if [[ "$was_offline" -eq 1 ]]; then
      notify_homeboard_refresh
    fi
    exit 0
  fi

  # Connectivity failed
  CONSECUTIVE_FAILURES=$((CONSECUTIVE_FAILURES + 1))
  LAST_DIAGNOSIS="$diagnosis"
  log warning "Connectivity check failed (#${CONSECUTIVE_FAILURES}, diagnosis=${diagnosis}, iface=${primary_iface:-none})"

  # Always ensure Wi-Fi power save is disabled (safe & non-disruptive)
  disable_wifi_powersave "$wifi"

  local action_taken="none"
  local settle_sec="$RECOVERY_SETTLE_SEC"
  local should_reboot=0

  if [[ "$CONSECUTIVE_FAILURES" -eq 1 ]]; then
    log info "First failure detected; waiting one cycle before running recovery"
  elif [[ "$CONSECUTIVE_FAILURES" -eq 2 ]]; then
    if [[ "$diagnosis" == "dns_failed" ]]; then
      action_taken="dns_refresh"
      action_dns_refresh "$primary_iface"
    else
      action_taken="wifi_reconnect"
      action_wifi_reconnect "$wifi" "$eth"
    fi
  elif [[ "$CONSECUTIVE_FAILURES" -eq 4 ]]; then
    if [[ "$diagnosis" == "dns_failed" ]]; then
      action_taken="service_restart"
      settle_sec="$SERVICE_SETTLE_SEC"
      action_service_restart "$wifi"
    else
      action_taken="radio_cycle"
      action_radio_cycle "$wifi" "$eth"
    fi
  elif [[ "$CONSECUTIVE_FAILURES" -eq 6 ]]; then
    action_taken="service_restart"
    settle_sec="$SERVICE_SETTLE_SEC"
    action_service_restart "$wifi"
  elif [[ "$CONSECUTIVE_FAILURES" -eq 9 ]]; then
    if [[ "$diagnosis" == "link_down" && -n "$wifi" ]]; then
      action_taken="driver_reload"
      settle_sec="$SERVICE_SETTLE_SEC"
      action_driver_reload "$wifi"
    elif [[ "$diagnosis" != "wan_down" ]]; then
      action_taken="service_restart"
      settle_sec="$SERVICE_SETTLE_SEC"
      action_service_restart "$wifi"
    fi
  elif [[ "$CONSECUTIVE_FAILURES" -ge 15 ]]; then
    if can_safe_reboot "$now" "$diagnosis"; then
      action_taken="reboot"
      should_reboot=1
    elif [[ $((CONSECUTIVE_FAILURES % RECONNECT_RETRY_MOD)) -eq 0 ]]; then
      # Periodic gentle retry during prolonged outages / ISP downtime
      if [[ "$diagnosis" == "dns_failed" ]]; then
        action_taken="dns_refresh"
        action_dns_refresh "$primary_iface"
      else
        action_taken="wifi_reconnect"
        action_wifi_reconnect "$wifi" "$eth"
      fi
    fi
  fi

  if [[ "$action_taken" != "none" ]]; then
    RECOVERY_ATTEMPTS=$((RECOVERY_ATTEMPTS + 1))
    LAST_ACTION="$action_taken"
    LAST_ACTION_EPOCH="$now"
  fi

  if [[ "$should_reboot" -eq 1 ]]; then
    REBOOT_TIMESTAMPS="${REBOOT_TIMESTAMPS:+${REBOOT_TIMESTAMPS} }${now}"
    log err "All local network recovery steps failed (${CONSECUTIVE_FAILURES} checks, diagnosis=${diagnosis}); rebooting Raspberry Pi"
    save_state
    write_status_json "false" "$diagnosis" "$primary_iface" "true" "$now" "$checked_iso"
    run_cmd systemctl reboot
    exit 0
  fi

  # If we performed a recovery action, pause briefly and verify if connectivity returned
  if [[ "$action_taken" != "none" ]]; then
    [[ "$DRY_RUN" -eq 0 ]] && [[ "$settle_sec" -gt 0 ]] && sleep "$settle_sec"
    local post_diagnosis
    post_diagnosis="$(diagnose_connectivity)"
    if [[ "$post_diagnosis" == "online" ]]; then
      log info "Recovery action '${action_taken}' succeeded! Internet connectivity restored."
      CONSECUTIVE_FAILURES=0
      RECOVERY_ATTEMPTS=0
      LAST_DIAGNOSIS="online"
      LAST_ONLINE_EPOCH="$now"
      LAST_RECOVERED_EPOCH="$now"
      save_state
      write_status_json "true" "online" "$primary_iface" "false" "$now" "$checked_iso"
      notify_homeboard_refresh
      exit 0
    fi
    diagnosis="$post_diagnosis"
    LAST_DIAGNOSIS="$diagnosis"
    log warning "Connectivity still down after '${action_taken}' (diagnosis=${diagnosis})"
  fi

  local recovering="false"
  if [[ "$CONSECUTIVE_FAILURES" -ge 2 && "$diagnosis" != "wan_down" ]]; then
    recovering="true"
  fi

  save_state
  write_status_json "false" "$diagnosis" "$primary_iface" "$recovering" "$now" "$checked_iso"
  exit 0
}

main "$@"
