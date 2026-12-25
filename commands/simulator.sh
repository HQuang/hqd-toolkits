#!/usr/bin/env bash
DESCRIPTION="Chạy emulator Android qua Docker (budtmo/docker-android)"

run() {
  local sim_image_repo="budtmo/docker-android" sim_android="14.0"
  local sim_novnc_base=6080 sim_adb_base=5600 sim_novnc_inner=6080 sim_adb_inner=5555
  local sim_default_device="Samsung Galaxy S10"
  local -a sim_devices=(
    "Samsung Galaxy S10" "Samsung Galaxy S9" "Samsung Galaxy S8" "Samsung Galaxy S7 Edge"
    "Samsung Galaxy S7" "Samsung Galaxy S6" "Nexus 4" "Nexus 5" "Nexus One" "Nexus S"
    "Nexus 7" "Pixel C"
  )
  local -a sim_device_types=(Phone Phone Phone Phone Phone Phone Phone Phone Phone Phone Tablet Tablet)
  local sim_docker_mode=""

  local opt_device="" opt_instance="" opt_playstore=0 opt_persist=0 opt_port="" opt_adb_port=""
  local opt_password="${HQD_SIM_VNC_PASSWORD:-}" opt_lan=0 opt_pause=0 opt_follow=0
  local opt_tail=200 opt_emulator=0 opt_yes=0 opt_remove_docker=0
  local dev_name="" dev_index=""
  local sim_kvm="${SIM_KVM_DEVICE:-/dev/kvm}"
  local i_state="" i_image="" i_device="" i_playstore="" i_persist="" i_port="" i_adb="" i_lan="" i_instance=1 i_name="" i_flags=""
  local pick_c=""
  local sim_state_dir="$HQD_HOME/state/simulator"
  local sim_receipt="$HQD_HOME/state/simulator/receipt"
  local -A rcpt=()
  local sim_apt_updated=0
  local sim_adb_where="" sim_adb_port="" sim_aapt_where=""

  # Nạp helper từ cùng cây thư mục với file lệnh này (package hoặc $HQD_HOME), để
  # bản lệnh và bản helper luôn đi cùng nhau.
  local sim_lib_dir sim_part
  sim_lib_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/scripts/simulator"
  for sim_part in simulator-lib.sh simulator-host.sh; do
    if [[ ! -f "$sim_lib_dir/$sim_part" ]]; then
      echo "Thiếu $sim_lib_dir/$sim_part; cài lại hqd-toolkits." >&2
      return 1
    fi
    # shellcheck source=/dev/null
    source "$sim_lib_dir/$sim_part"
  done

  sim_usage() {
    cat <<'HELP'
Dùng: hqd-toolkits simulator <lệnh> [tuỳ chọn]

Lệnh:
  install     [--playstore] [-y|--yes]          Cài Docker, KVM và image (hỏi trước khi cài)
  uninstall   [-y|--yes] [--remove-docker]      Gỡ những gì lệnh install đã thêm
  status                                        Trạng thái dependency và các thiết bị
  doctor                                        Chẩn đoán lỗi kèm cách sửa
  device_list                                   Danh sách thiết bị và cổng mặc định
  start       [--device "Samsung Galaxy S10"] [--instance N] [--playstore] [--persist]
              [--port <novnc>] [--adb-port <adb>] [--password <pw>] [--lan]
  stop        [--device <tên> [--instance N]] [--pause]   Dừng (hoặc tạm dừng) thiết bị
  restart     [--device <tên> [--instance N]]             Khởi động lại thiết bị
  refresh     [--device <tên> [--instance N]] [-y|--yes]  Làm mới thiết bị từ image mới nhất (xoá dữ liệu)
  logs        [--device <tên> [--instance N]] [-f|--follow] [-n|--tail 200] [--emulator]
  install_app [--device <tên> [--instance N]]             Cài các APK còn thiếu từ thư mục app
  remove      [--device <tên> [--instance N]] [-y|--yes]  Xoá thiết bị (container và volume persist)

Ghi chú:
  Image: budtmo/docker-android:emulator_14.0 (--playstore: emulator_playstore_14.0).
  Cổng mặc định theo thứ tự trong device_list: noVNC 6080+i, adb 5600+i (chỉ 127.0.0.1).
  --instance N (1–9, mặc định 1) chạy thêm bản sao của cùng thiết bị, cổng cộng thêm 100×(N-1).
  --lan mở noVNC ra mạng và bắt buộc có mật khẩu.
  HQD_SIM_VNC_PASSWORD   Mật khẩu VNC (an toàn hơn --password vì argv hiện trong ps).
  SIMULATOR_APPS_DIR     Thư mục APK (mặc định $HQD_HOME/Simulator/apps).
HELP
  }

  sim_cmd_start() {
    if (( opt_lan )) && [[ -z "$opt_password" ]]; then
      sim_fail "--lan cần mật khẩu: dùng --password hoặc HQD_SIM_VNC_PASSWORD."
      return 1
    fi
    sim_resolve_device "${opt_device:-$sim_default_device}" || return 1
    [[ -e "$sim_kvm" ]] || { sim_fail "Không có $sim_kvm. Chạy: hqd-toolkits simulator install (hoặc simulator doctor)."; return 1; }
    sim_docker_ready || return 1
    local c port adb instance="${opt_instance:-1}"
    c="$(sim_container "$dev_name" "$instance")"
    port="${opt_port:-$(sim_default_port "$dev_index" "$instance")}"
    adb="${opt_adb_port:-$(sim_default_adb_port "$dev_index" "$instance")}"
    if sim_inspect "$c"; then
      case "$i_state" in
        running)
          echo "Thiết bị đang chạy."
          sim_print_access "$i_name" "$i_port" "$i_adb" "$i_lan"
          return 0
          ;;
        paused)
          sim_dk unpause "$c" >/dev/null || return 1
          sim_print_access "$i_name" "$i_port" "$i_adb" "$i_lan"
          return 0
          ;;
      esac
      if [[ "$i_playstore" == "$opt_playstore" && "$i_persist" == "$opt_persist" && "$i_port" == "$port" \
        && "$i_adb" == "$adb" && "$i_lan" == "$opt_lan" ]]; then
        sim_dk start "$c" >/dev/null || return 1
        sim_print_access "$i_name" "$i_port" "$i_adb" "$i_lan"
        return 0
      fi
      if [[ "$i_persist" == 1 ]]; then
        sim_warn "Cấu hình khác lần trước, tạo lại container $c (volume persist được giữ)."
      else
        sim_warn "Cấu hình khác lần trước, tạo lại container $c; dữ liệu thiết bị cũ sẽ mất."
      fi
      sim_dk rm -f "$c" >/dev/null || return 1
    fi
    sim_create
  }

  sim_cmd_stop() {
    sim_docker_ready || return 1
    sim_pick || return 1
    if (( opt_pause )); then
      case "$i_state" in
        running) sim_dk pause "$pick_c" >/dev/null || return 1
          echo "Đã tạm dừng $i_name (vẫn giữ RAM). Chạy tiếp: hqd-toolkits simulator start $i_flags" ;;
        paused) echo "$i_name đã tạm dừng từ trước." ;;
        *) sim_fail "$i_name không chạy ($i_state), không tạm dừng được."; return 1 ;;
      esac
      return 0
    fi
    case "$i_state" in
      running|paused|restarting) sim_dk stop "$pick_c" >/dev/null || return 1; echo "Đã dừng $i_name." ;;
      *) echo "$i_name đã dừng ($i_state)." ;;
    esac
  }

  sim_cmd_restart() {
    sim_docker_ready || return 1
    sim_pick || return 1
    if [[ "$i_state" != running ]]; then
      sim_fail "$i_name không chạy ($i_state). Chạy: hqd-toolkits simulator start $i_flags"
      return 1
    fi
    [[ "$i_persist" == 1 ]] || sim_warn "Thiết bị không dùng --persist: dữ liệu sẽ mất sau khi khởi động lại."
    sim_dk restart "$pick_c" >/dev/null || return 1
    echo "Đã khởi động lại $i_name."
  }

  sim_cmd_refresh() {
    sim_docker_ready || return 1
    sim_pick || return 1
    local c="$pick_c" env_out password
    env_out="$(sim_dk inspect "$c" --format '{{range .Config.Env}}{{println .}}{{end}}' 2>/dev/null || true)"
    password="$(sed -n 's/^VNC_PASSWORD=//p' <<<"$env_out" | head -n1)"
    sim_resolve_device "$i_device" || return 1
    if ! sim_confirm "Làm mới $i_name? Container và toàn bộ dữ liệu (kể cả volume persist) sẽ bị xoá."; then
      echo "Đã huỷ, không xoá gì." >&2
      return 1
    fi
    opt_playstore="${i_playstore:-0}" opt_persist="${i_persist:-0}" opt_lan="${i_lan:-0}"
    opt_port="$i_port" opt_adb_port="$i_adb" opt_password="$password" opt_instance="$i_instance"
    local image
    image="$(sim_image "$opt_playstore")"
    sim_dk pull "$image" || sim_warn "Không pull được $image, dùng bản có sẵn trên máy."
    sim_dk rm -f "$c" >/dev/null || return 1
    if sim_dk volume inspect "$c" >/dev/null 2>&1; then
      sim_dk volume rm "$c" >/dev/null || { sim_fail "Không xoá được volume $c."; return 1; }
    fi
    sim_create || return 1
    echo "Thiết bị đã được làm mới. Cài lại app: hqd-toolkits simulator install_app $i_flags"
  }

  sim_cmd_remove() {
    sim_docker_ready || return 1
    sim_pick || return 1
    local c="$pick_c" has_volume=0
    sim_dk volume inspect "$c" >/dev/null 2>&1 && has_volume=1
    local what="container $c"
    (( has_volume )) && what+=" và volume dữ liệu $c"
    if ! sim_confirm "Xoá $i_name ($what)? Không khôi phục được."; then
      echo "Đã huỷ, không xoá gì." >&2
      return 1
    fi
    sim_dk rm -f "$c" >/dev/null || { sim_fail "Không xoá được container $c."; return 1; }
    if (( has_volume )); then
      sim_dk volume rm "$c" >/dev/null || { sim_fail "Đã xoá container nhưng không xoá được volume $c."; return 1; }
    fi
    echo "Đã xoá $i_name. Image và cấu hình cài đặt được giữ nguyên."
  }

  sim_cmd_logs() {
    sim_docker_ready || return 1
    sim_pick || return 1
    if (( opt_emulator )); then
      [[ "$i_state" == running ]] || { sim_fail "$i_name không chạy ($i_state); --emulator cần thiết bị đang chạy."; return 1; }
      local -a tail_args=(tail -n "$opt_tail")
      (( opt_follow )) && tail_args+=(-F)
      sim_dk exec "$pick_c" "${tail_args[@]}" /home/androidusr/logs/device.stdout.log
      return
    fi
    local -a log_args=(--tail "$opt_tail")
    (( opt_follow )) && log_args+=(--follow)
    sim_dk logs "${log_args[@]}" "$pick_c"
  }

  sim_cmd_status() {
    if ! sim_docker_ready; then
      echo "Docker: chưa sẵn sàng"
      return 1
    fi
    echo "Docker: OK ($([[ "$sim_docker_mode" == sudo ]] && echo "qua sudo" || echo "trực tiếp"))"
    local image playstore id
    local -A local_ids=()
    for playstore in 0 1; do
      image="$(sim_image "$playstore")"
      id="$(sim_dk image inspect "$image" --format '{{.Id}}' 2>/dev/null || true)"
      local_ids[$playstore]="$id"
      if [[ -n "$id" ]]; then
        echo "Image $image: có (${id:0:19})"
      elif (( playstore == 0 )); then
        echo "Image $image: chưa có"
      fi
    done
    local names_out n running=0 status_text url
    local -a names=()
    names_out="$(sim_container_names)" || return 1
    [[ -n "$names_out" ]] && mapfile -t names <<<"$names_out"
    if (( ${#names[@]} == 0 )); then
      echo "Thiết bị: chưa có. Chạy: hqd-toolkits simulator start"
      return 1
    fi
    echo "Thiết bị:"
    for n in "${names[@]}"; do
      sim_inspect "$n" || { echo "  $n: không đọc được trạng thái"; continue; }
      status_text="-"
      if [[ "$i_state" == running ]]; then
        running=1
        status_text="$(sim_dk exec "$n" cat device_status 2>/dev/null | tr -d '\r' | head -n1 || true)"
        status_text="${status_text:-?}"
      fi
      if [[ "$i_lan" == 1 ]]; then url="http://<IP máy này>:$i_port"; else url="http://127.0.0.1:$i_port"; fi
      printf '  %-24s %-8s device_status=%s  %s  adb 127.0.0.1:%s  persist=%s lan=%s' \
        "$i_name" "$i_state" "$status_text" "$url" "$i_adb" "${i_persist:-0}" "${i_lan:-0}"
      id="${local_ids[${i_playstore:-0}]:-}"
      [[ -n "$id" && -n "$i_image" && "$id" != "$i_image" ]] && printf '  [image cũ, chạy refresh để cập nhật]'
      printf '\n'
    done
    (( running ))
  }

  # Duyệt cờ sau subcommand; $1 là danh sách cờ subcommand chấp nhận.
  sim_parse_flags() {
    local allowed=" $1 " sub="$2" key
    shift 2
    while (( $# )); do
      case "$1" in
        --device) key=device ;;
        --instance) key=instance ;;
        --playstore) key=playstore ;;
        --persist) key=persist ;;
        --port) key=port ;;
        --adb-port) key=adb-port ;;
        --password) key=password ;;
        --lan) key=lan ;;
        --pause) key=pause ;;
        -f|--follow) key=follow ;;
        -n|--tail) key=tail ;;
        --emulator) key=emulator ;;
        -y|--yes) key=yes ;;
        --remove-docker) key=remove-docker ;;
        *) sim_fail "Tham số không hợp lệ cho '$sub': $1. Dùng: hqd-toolkits simulator --help"; return 1 ;;
      esac
      [[ "$allowed" == *" $key "* ]] || { sim_fail "Cờ $1 không dùng được với '$sub'."; return 1; }
      case "$key" in
        device|instance|port|adb-port|password|tail)
          [[ $# -ge 2 && -n "$2" ]] || { sim_fail "Cờ $1 cần giá trị."; return 1; }
          case "$key" in
            device) opt_device="$2" ;;
            instance) [[ "$2" =~ ^[1-9]$ ]] || { sim_fail "Instance không hợp lệ: $2 (1–9)."; return 1; }; opt_instance="$2" ;;
            port) sim_valid_port "$2" || { sim_fail "Cổng không hợp lệ: $2"; return 1; }; opt_port=$((10#$2)) ;;
            adb-port) sim_valid_port "$2" || { sim_fail "Cổng không hợp lệ: $2"; return 1; }; opt_adb_port=$((10#$2)) ;;
            password) opt_password="$2" ;;
            tail) [[ "$2" =~ ^[0-9]{1,7}$ ]] || { sim_fail "Số dòng không hợp lệ: $2"; return 1; }; opt_tail=$((10#$2)) ;;
          esac
          shift 2
          ;;
        *)
          case "$key" in
            playstore) opt_playstore=1 ;;
            persist) opt_persist=1 ;;
            lan) opt_lan=1 ;;
            pause) opt_pause=1 ;;
            follow) opt_follow=1 ;;
            emulator) opt_emulator=1 ;;
            yes) opt_yes=1 ;;
            remove-docker) opt_remove_docker=1 ;;
          esac
          shift
          ;;
      esac
    done
  }

  sim_require_linux() {
    [[ "$(uname -s)" == Linux ]] || sim_fail "simulator chỉ hỗ trợ Linux (docker-android cần KVM trên host Linux)."
  }

  sim_device_list() {
    local running="" i name marks
    if sim_docker_ready quiet; then
      running="$(sim_dk ps --filter label=hqd.simulator=1 --filter status=running \
        --format '{{.Label "hqd.simulator.device"}}' 2>/dev/null || true)"
    fi
    local type=""
    for i in "${!sim_devices[@]}"; do
      name="${sim_devices[$i]}"
      if [[ "${sim_device_types[$i]}" != "$type" ]]; then
        type="${sim_device_types[$i]}"
        echo "$type:"
      fi
      marks=""
      [[ "$name" == "$sim_default_device" ]] && marks+=" (mặc định)"
      if [[ -n "$running" ]] && grep -qxF "$name" <<<"$running"; then marks+=" [đang chạy]"; fi
      printf '  %-24s noVNC %-5s adb %s%s\n' "$name" "$(sim_default_port "$i")" "$(sim_default_adb_port "$i")" "$marks"
    done
  }

  sim_cmd_install_app() {
    sim_docker_ready || return 1
    sim_pick || return 1
    if [[ "$i_state" != running ]]; then
      sim_fail "$i_name không chạy ($i_state). Chạy: hqd-toolkits simulator start $i_flags"
      return 1
    fi
    local c="$pick_c" dir boot pkgs
    local -a files=()
    dir="$(sim_apps_dir)"
    if [[ -d "$dir" ]]; then
      local nullglob_was=0
      shopt -q nullglob && nullglob_was=1
      shopt -s nullglob
      files=("$dir"/*)
      (( nullglob_was )) || shopt -u nullglob
    fi
    local -a regular=()
    local f
    for f in "${files[@]}"; do [[ -f "$f" ]] && regular+=("$f"); done
    if (( ${#regular[@]} == 0 )); then
      echo "Không có app nào trong $dir."
      return 0
    fi
    sim_adb_port="$i_adb"
    sim_adb_detect "$c" || return 1
    boot="$(sim_adb "$c" shell getprop sys.boot_completed 2>/dev/null | tr -d '[:space:]')" || true
    if [[ "$boot" != 1 ]]; then
      sim_fail "$i_name chưa boot xong. Xem: hqd-toolkits simulator status"
      return 1
    fi
    sim_aapt_tool "$c" || { sim_fail "Không có aapt2/aapt để đọc package name. Chạy: hqd-toolkits simulator install"; return 1; }
    pkgs="$(sim_adb "$c" shell pm list packages 2>/dev/null | tr -d '\r' | sed -n 's/^package://p')" || true
    if [[ -z "$pkgs" ]]; then
      sim_fail "Không lấy được danh sách app trên $i_name."
      return 1
    fi
    local installed=0 skipped=0 failed=0 warned=0
    local name badging pkg out copied remote rc
    sim_copy_apk() {
      (( copied )) && return 0
      sim_dk exec "$c" mkdir -p /tmp/hqd-apps >/dev/null 2>&1 && sim_dk cp "$f" "$c:$remote" >/dev/null 2>&1 && copied=1
    }
    for f in "${regular[@]}"; do
      name="${f##*/}"
      if [[ "${name,,}" != *.apk ]]; then
        echo "WARN $name: chưa hỗ trợ (chỉ cài file .apk)"
        warned=$((warned + 1))
        continue
      fi
      copied=0 remote="/tmp/hqd-apps/$name"
      badging=""
      if [[ "$sim_aapt_where" == container:* ]]; then
        if sim_copy_apk; then
          badging="$(sim_dk exec "$c" "${sim_aapt_where#container:}" dump badging "$remote" 2>/dev/null || true)"
        fi
      else
        badging="$("${sim_aapt_where#host:}" dump badging "$f" 2>/dev/null || true)"
      fi
      pkg="$(sed -n "s/^package: name='\([^']*\)'.*/\1/p" <<<"$badging" | head -n1)"
      if [[ -z "$pkg" ]]; then
        echo "FAIL $name: không đọc được package name"
        failed=$((failed + 1))
      elif grep -qxF "$pkg" <<<"$pkgs"; then
        echo "SKIP $name (đã có: $pkg)"
        skipped=$((skipped + 1))
      else
        rc=0
        if [[ "$sim_adb_where" == host ]]; then
          out="$(sim_adb "$c" install "$f" 2>&1)" || rc=$?
        elif sim_copy_apk; then
          out="$(sim_adb "$c" install "$remote" 2>&1)" || rc=$?
        else
          out="không copy được APK vào container"; rc=1
        fi
        if (( rc == 0 )) && [[ "$out" != *Failure* ]]; then
          echo "INSTALLED $name ($pkg)"
          installed=$((installed + 1))
        else
          echo "FAIL $name: $(tail -n1 <<<"$out" | tr -d '\r')"
          failed=$((failed + 1))
        fi
      fi
      (( copied )) && sim_dk exec "$c" rm -f "$remote" >/dev/null 2>&1
    done
    echo "INSTALLED=$installed SKIP=$skipped FAIL=$failed WARN=$warned"
    (( failed == 0 ))
  }

  local sub="${1:-}"
  case "$sub" in
    ""|-h|--help) sim_usage; return 0 ;;
  esac
  shift

  local flags
  case "$sub" in
    install) flags="playstore yes" ;;
    uninstall) flags="yes remove-docker" ;;
    status|doctor|device_list) flags="" ;;
    start) flags="device instance playstore persist port adb-port password lan" ;;
    stop) flags="device instance pause" ;;
    restart|install_app) flags="device instance" ;;
    refresh|remove) flags="device instance yes" ;;
    logs) flags="device instance follow tail emulator" ;;
    *) sim_fail "Lệnh không hợp lệ: $sub. Dùng: hqd-toolkits simulator --help"; return 1 ;;
  esac
  sim_parse_flags "$flags" "$sub" "$@" || return 1

  if [[ "$sub" == device_list ]]; then
    sim_device_list
    return 0
  fi
  sim_require_linux || return 1

  case "$sub" in
    *) "sim_cmd_$sub" || return 1 ;;
  esac
}
