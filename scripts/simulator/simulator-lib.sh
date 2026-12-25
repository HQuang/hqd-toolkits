#!/usr/bin/env bash
# Helpers for commands/simulator.sh. Sourced inside its run(), so they read and set
# that function's local state (sim_*, opt_*, i_*, rcpt) through bash dynamic scoping.

sim_fail() { echo "$*" >&2; return 1; }

sim_resolve_device() {
  local wanted="${1,,}" i
  for i in "${!sim_devices[@]}"; do
    if [[ "${sim_devices[$i],,}" == "$wanted" ]]; then
      dev_name="${sim_devices[$i]}"; dev_index="$i"; return 0
    fi
  done
  sim_fail "Không có thiết bị: $1. Xem: hqd-toolkits simulator device_list"
}

sim_slug() {
  local s="${1,,}"
  s="${s//[^a-z0-9]/-}"
  while [[ "$s" == *--* ]]; do s="${s//--/-}"; done
  s="${s#-}"; s="${s%-}"
  printf '%s\n' "$s"
}

# Instance 1 giữ tên gốc; instance N > 1 thêm hậu tố -N.
sim_container() {
  local instance="${2:-1}"
  if (( instance > 1 )); then
    printf 'hqd-sim-%s-%s\n' "$(sim_slug "$1")" "$instance"
  else
    printf 'hqd-sim-%s\n' "$(sim_slug "$1")"
  fi
}

# Cổng mặc định: vị trí thiết bị i và instance N cho 6080 + i + 100(N-1), 5600 + i + 100(N-1).
sim_default_port() { printf '%s\n' $((sim_novnc_base + $1 + 100 * (${2:-1} - 1))); }

sim_default_adb_port() { printf '%s\n' $((sim_adb_base + $1 + 100 * (${2:-1} - 1))); }

# Tên hiển thị và cờ để chỉ đúng thiết bị/instance trong thông báo.
sim_display_name() { if (( ${2:-1} > 1 )); then printf '%s #%s\n' "$1" "$2"; else printf '%s\n' "$1"; fi; }
sim_target_flags() { if (( ${2:-1} > 1 )); then printf -- '--device "%s" --instance %s\n' "$1" "$2"; else printf -- '--device "%s"\n' "$1"; fi; }

sim_valid_port() { [[ "$1" =~ ^[0-9]{1,5}$ ]] && (( 10#$1 >= 1 && 10#$1 <= 65535 )); }

sim_image() {
  if (( ${1:-0} )); then
    printf '%s:emulator_playstore_%s\n' "$sim_image_repo" "$sim_android"
  else
    printf '%s:emulator_%s\n' "$sim_image_repo" "$sim_android"
  fi
}

sim_confirm() {
  local answer=""
  if (( opt_yes )); then
    echo "$1 [y/N] y" >&2
    return 0
  fi
  printf '%s [y/N] ' "$1" >&2
  IFS= read -r answer || answer=""
  answer="${answer,,}"
  [[ "$answer" == y || "$answer" == yes ]]
}

# Chọn cách gọi docker một lần: trực tiếp nếu daemon cho phép, ngược lại qua sudo.
# Tham số "quiet" chỉ thử sudo không hỏi mật khẩu và không in lỗi.
sim_docker_ready() {
  [[ -n "$sim_docker_mode" ]] && return 0
  local quiet="${1:-}"
  if ! command -v docker >/dev/null 2>&1; then
    [[ -n "$quiet" ]] || sim_fail "Chưa có Docker. Chạy: hqd-toolkits simulator install"
    return 1
  fi
  if docker info >/dev/null 2>&1; then
    sim_docker_mode=direct
  elif command -v sudo >/dev/null 2>&1 && {
    if [[ -n "$quiet" ]]; then sudo -n docker info >/dev/null 2>&1; else sudo docker info >/dev/null 2>&1; fi
  }; then
    sim_docker_mode=sudo
  else
    [[ -n "$quiet" ]] || sim_fail "Không kết nối được Docker daemon. Thử: sudo systemctl start docker, hoặc chạy: hqd-toolkits simulator doctor"
    return 1
  fi
}

sim_dk() {
  sim_docker_ready || return 1
  if [[ "$sim_docker_mode" == sudo ]]; then
    local -a sudo_cmd=(sudo)
    [[ -n "${VNC_PASSWORD:-}" ]] && sudo_cmd+=(--preserve-env=VNC_PASSWORD)
    "${sudo_cmd[@]}" docker "$@"
  else
    docker "$@"
  fi
}

sim_warn() { echo "WARN: $*" >&2; }

# Đọc trạng thái và label của một container vào các biến i_*; trả 1 nếu không tồn tại.
sim_inspect() {
  local out
  out="$(sim_dk inspect "$1" --format '{{.State.Status}}|{{.Image}}|{{index .Config.Labels "hqd.simulator.device"}}|{{index .Config.Labels "hqd.simulator.playstore"}}|{{index .Config.Labels "hqd.simulator.persist"}}|{{index .Config.Labels "hqd.simulator.port"}}|{{index .Config.Labels "hqd.simulator.adb_port"}}|{{index .Config.Labels "hqd.simulator.lan"}}|{{index .Config.Labels "hqd.simulator.instance"}}' 2>/dev/null)" || return 1
  [[ -n "$out" ]] || return 1
  IFS='|' read -r i_state i_image i_device i_playstore i_persist i_port i_adb i_lan i_instance <<<"$out"
  [[ "$i_instance" =~ ^[1-9]$ ]] || i_instance=1
  i_name="$(sim_display_name "$i_device" "$i_instance")"
  i_flags="$(sim_target_flags "$i_device" "$i_instance")"
}

sim_container_names() {
  local out
  out="$(sim_dk ps -a --filter label=hqd.simulator=1 --format '{{.Names}}')" || return 1
  printf '%s\n' "$out" | sed '/^$/d' | sort
}

# Chọn thiết bị cho stop/restart/refresh/logs/install_app; kết quả ở pick_c và i_*.
sim_pick() {
  local -a names=() labels=()
  local n names_out
  if [[ -n "$opt_device" ]]; then
    sim_resolve_device "$opt_device" || return 1
    pick_c="$(sim_container "$dev_name" "${opt_instance:-1}")"
    sim_inspect "$pick_c" || sim_fail "Thiết bị $(sim_display_name "$dev_name" "${opt_instance:-1}") chưa được tạo. Chạy: hqd-toolkits simulator start $(sim_target_flags "$dev_name" "${opt_instance:-1}")"
    return
  fi
  if [[ -n "$opt_instance" ]]; then
    sim_fail "--instance cần đi cùng --device."
    return 1
  fi
  names_out="$(sim_container_names)" || return 1
  [[ -n "$names_out" ]] && mapfile -t names <<<"$names_out"
  if (( ${#names[@]} == 0 )); then
    sim_fail "Chưa có thiết bị nào. Chạy: hqd-toolkits simulator start"
    return
  fi
  if (( ${#names[@]} == 1 )); then
    pick_c="${names[0]}"
  else
    for n in "${names[@]}"; do
      if sim_inspect "$n"; then
        labels+=("$i_name ($i_state, noVNC $i_port, adb $i_adb)")
      else
        labels+=("$n (không đọc được trạng thái)")
      fi
    done
    if [[ ! -t 0 ]]; then
      echo "Có nhiều thiết bị, hãy chọn bằng --device <tên>:" >&2
      printf '  %s\n' "${labels[@]}" >&2
      return 1
    fi
    local PS3="Chọn thiết bị (số): " choice=""
    select choice in "${labels[@]}"; do
      if [[ -n "$choice" ]]; then pick_c="${names[REPLY-1]}"; fi
      break
    done
    [[ -n "$pick_c" ]] || { sim_fail "Không có thiết bị nào được chọn."; return 1; }
  fi
  sim_inspect "$pick_c" || sim_fail "Không đọc được trạng thái của $pick_c."
}

# Cổng bận (do thiết bị khác của lệnh này hoặc tiến trình khác) thì báo owner và trả 1.
# In mô tả vấn đề nếu cổng bận (thiết bị khác của lệnh này hoặc tiến trình khác); rỗng nếu trống.
sim_port_problem() {
  local port="$1" self="$2" used out owner
  used="$( { sim_dk ps -a --filter "label=hqd.simulator.port=$port" --format '{{.Names}}'
    sim_dk ps -a --filter "label=hqd.simulator.adb_port=$port" --format '{{.Names}}'; } 2>/dev/null \
    | sed '/^$/d' | grep -vxF "$self" | head -n1 || true)"
  if [[ -n "$used" ]]; then
    echo "Cổng $port đã được thiết bị $used dùng."
    return 0
  fi
  if ! command -v ss >/dev/null 2>&1; then
    sim_warn "Không có lệnh ss, bỏ qua kiểm tra cổng $port."
    return 0
  fi
  out="$(ss -ltnpH "sport = :$port" 2>/dev/null || true)"
  [[ -n "$out" ]] || return 0
  owner="$(grep -o 'users:(("[^"]*",pid=[0-9]*' <<<"$out" | head -n1 | sed 's/users:(("\([^"]*\)",pid=\([0-9]*\)/\1 (PID \2)/' || true)"
  echo "Cổng $port đang bị chiếm bởi ${owner:-một tiến trình không rõ}."
}

sim_check_port() {
  local problem
  problem="$(sim_port_problem "$1" "$2")"
  [[ -z "$problem" ]] || sim_fail "$problem Dừng tiến trình đó hoặc chọn cổng khác bằng --port/--adb-port."
}

sim_warn_memory() {
  local kb
  kb="$(awk '/^MemAvailable:/ {print $2}' "${SIM_MEMINFO:-/proc/meminfo}" 2>/dev/null || true)"
  if [[ "$kb" =~ ^[0-9]+$ ]] && (( kb < 4 * 1024 * 1024 )); then
    sim_warn "RAM trống còn $((kb / 1024)) MB; mỗi emulator cần khoảng 2–4 GB."
  fi
}

sim_print_access() {
  local device="$1" port="$2" adb="$3" lan="$4"
  echo "Thiết bị: $device"
  if [[ "$lan" == 1 ]]; then
    echo "noVNC: http://<IP máy này>:$port (mở cho mạng LAN, cần mật khẩu)"
  else
    echo "noVNC: http://127.0.0.1:$port"
  fi
  echo "adb: adb connect 127.0.0.1:$adb"
  echo "Xem trạng thái boot: hqd-toolkits simulator status"
}

# Tạo container mới cho dev_name theo opt_*.
sim_create() {
  local c image port adb bind=127.0.0.1 instance="${opt_instance:-1}"
  c="$(sim_container "$dev_name" "$instance")"
  image="$(sim_image "$opt_playstore")"
  port="${opt_port:-$(sim_default_port "$dev_index" "$instance")}"
  adb="${opt_adb_port:-$(sim_default_adb_port "$dev_index" "$instance")}"
  (( opt_lan )) && bind=0.0.0.0
  if ! sim_dk pull "$image"; then
    sim_dk image inspect "$image" >/dev/null 2>&1 || { sim_fail "Không tải được image $image."; return 1; }
    sim_warn "Không pull được $image, dùng bản có sẵn trên máy."
  fi
  sim_check_port "$port" "$c" || return 1
  sim_check_port "$adb" "$c" || return 1
  sim_warn_memory
  local -a args=(run -d --name "$c"
    --label hqd.simulator=1 --label "hqd.simulator.device=$dev_name"
    --label "hqd.simulator.playstore=$opt_playstore" --label "hqd.simulator.persist=$opt_persist"
    --label "hqd.simulator.port=$port" --label "hqd.simulator.adb_port=$adb" --label "hqd.simulator.lan=$opt_lan"
    --label "hqd.simulator.instance=$instance"
    --device /dev/kvm -p "$bind:$port:$sim_novnc_inner" -p "127.0.0.1:$adb:$sim_adb_inner"
    -e "EMULATOR_DEVICE=$dev_name" -e WEB_VNC=true)
  [[ -n "$opt_password" ]] && args+=(-e VNC_PASSWORD)
  (( opt_persist )) && args+=(-v "$c:/home/androidusr")
  args+=("$image")
  if [[ -n "$opt_password" ]]; then
    ( export VNC_PASSWORD="$opt_password"; sim_dk "${args[@]}" >/dev/null ) || { sim_fail "Không tạo được container $c."; return 1; }
  else
    sim_dk "${args[@]}" >/dev/null || { sim_fail "Không tạo được container $c."; return 1; }
  fi
  sim_print_access "$(sim_display_name "$dev_name" "$instance")" "$port" "$adb" "$opt_lan"
}

sim_apps_dir() { printf '%s\n' "${SIMULATOR_APPS_DIR:-$HQD_HOME/Simulator/apps}"; }

# Dò adb một lần (gọi ngoài subshell để giữ kết quả): ưu tiên bản trong container,
# không có thì dùng adb trên host qua cổng đã publish (sim_adb_port).
sim_adb_detect() {
  [[ -n "$sim_adb_where" ]] && return 0
  local found
  found="$(sim_dk exec "$1" sh -c 'command -v adb || ls "$ANDROID_HOME/platform-tools/adb" "$ANDROID_SDK_ROOT/platform-tools/adb" 2>/dev/null' 2>/dev/null | head -n1 || true)"
  if [[ -n "$found" ]]; then
    sim_adb_where="container:$found"
  elif command -v adb >/dev/null 2>&1; then
    sim_adb_where=host
    adb connect "127.0.0.1:$sim_adb_port" >/dev/null 2>&1 || true
  else
    sim_fail "Không có adb trong image lẫn trên máy này. Chạy: hqd-toolkits simulator install"
    return 1
  fi
}

sim_adb() {
  local c="$1"
  shift
  if [[ "$sim_adb_where" == host ]]; then
    adb -s "127.0.0.1:$sim_adb_port" "$@"
  else
    sim_dk exec "$c" "${sim_adb_where#container:}" "$@"
  fi
}

# Đặt sim_aapt_where thành container:<đường dẫn> hoặc host:<lệnh>; trả 1 nếu không có ở đâu.
sim_aapt_tool() {
  [[ -n "$sim_aapt_where" ]] && return 0
  local found
  found="$(sim_dk exec "$1" sh -c 'command -v aapt2 || ls -1 "$ANDROID_HOME"/build-tools/*/aapt2 2>/dev/null | sort -V | tail -n1' 2>/dev/null | head -n1 || true)"
  if [[ -n "$found" ]]; then
    sim_aapt_where="container:$found"
  elif command -v aapt2 >/dev/null 2>&1; then
    sim_aapt_where=host:aapt2
  elif command -v aapt >/dev/null 2>&1; then
    sim_aapt_where=host:aapt
  else
    return 1
  fi
}

sim_apt_remove() { sudo apt-get remove -y "$@"; }

# Receipt: key=value, chỉ nhận key trong whitelist với giá trị khớp mẫu; không bao giờ source.
sim_receipt_valid() {
  local key="$1" value="$2" image_re='budtmo/docker-android:[A-Za-z0-9._-]+'
  case "$key" in
    docker_pkg) [[ "$value" == docker.io ]] ;;
    docker_preexisting|kvm_modules_conf) [[ "$value" == 1 ]] ;;
    docker_group_added) [[ "$value" =~ ^[a-z_][a-z0-9_.-]{0,31}$ ]] ;;
    images) [[ "$value" =~ ^$image_re(\ $image_re)*$ ]] ;;
    adb_pkg) [[ "$value" == adb ]] ;;
    aapt_pkg) [[ "$value" == aapt ]] ;;
    kvm_pkg) [[ "$value" == cpu-checker ]] ;;
    *) return 1 ;;
  esac
}

sim_receipt_paths_safe() {
  local p
  for p in "$HQD_HOME/state" "$sim_state_dir" "$sim_receipt"; do
    if [[ -L "$p" ]]; then
      sim_fail "Từ chối dùng receipt: $p là symlink."
      return 1
    fi
  done
}

sim_receipt_read() {
  rcpt=()
  sim_receipt_paths_safe || return 1
  [[ -f "$sim_receipt" ]] || return 0
  local line key value
  while IFS= read -r line || [[ -n "$line" ]]; do
    [[ -n "$line" ]] || continue
    key="${line%%=*}"; value="${line#*=}"
    if [[ "$line" == *=* ]] && sim_receipt_valid "$key" "$value"; then
      rcpt[$key]="$value"
    else
      sim_warn "Bỏ qua dòng receipt không hợp lệ: ${line:0:60}"
    fi
  done < "$sim_receipt"
}

sim_receipt_write() {
  sim_receipt_paths_safe || return 1
  mkdir -p "$sim_state_dir" && chmod 700 "$sim_state_dir" || { sim_fail "Không tạo được $sim_state_dir."; return 1; }
  local tmp key
  tmp="$(mktemp "$sim_state_dir/.receipt.XXXXXX")" || return 1
  chmod 600 "$tmp"
  for key in $(printf '%s\n' "${!rcpt[@]}" | sort); do
    printf '%s=%s\n' "$key" "${rcpt[$key]}" >> "$tmp"
  done
  mv -f "$tmp" "$sim_receipt" || { rm -f "$tmp"; sim_fail "Không ghi được receipt."; return 1; }
}

sim_receipt_set() {
  rcpt[$1]="$2"
  sim_receipt_write
}

sim_apt_install() {
  if (( ! sim_apt_updated )); then
    sudo apt-get update || return 1
    sim_apt_updated=1
  fi
  sudo apt-get install -y "$@"
}
