#!/usr/bin/env bash
# Host setup for commands/simulator.sh: install, uninstall and doctor. Sourced inside
# its run() after simulator-lib.sh, sharing run()'s local state through dynamic scoping.

# Gỡ theo receipt; chỉ xoá state khi không còn gì phải theo dõi và không bước nào lỗi.
sim_cmd_uninstall() {
  sim_receipt_read || return 1
  local failed=0 docker_ok=0 n line
  local -a names=() volumes=()
  if command -v docker >/dev/null 2>&1 && sim_docker_ready; then
    docker_ok=1
  else
    sim_warn "Docker không truy cập được: bỏ qua container, volume và image."
  fi

  if (( docker_ok )); then
    line="$(sim_container_names 2>/dev/null || true)"
    [[ -n "$line" ]] && mapfile -t names <<<"$line"
    if (( ${#names[@]} )); then
      printf 'Thiết bị: %s\n' "${names[@]}"
      if sim_confirm "Gỡ ${#names[@]} container thiết bị ở trên?"; then
        sim_dk rm -f "${names[@]}" >/dev/null || { sim_warn "Gỡ container thất bại."; failed=1; }
      fi
    fi
    line="$(sim_dk volume ls --format '{{.Name}}' 2>/dev/null | grep '^hqd-sim-' || true)"
    [[ -n "$line" ]] && mapfile -t volumes <<<"$line"
    if (( ${#volumes[@]} )); then
      printf 'Volume persist: %s\n' "${volumes[@]}"
      if sim_confirm "Xoá ${#volumes[@]} volume dữ liệu persist ở trên? (không khôi phục được)"; then
        sim_dk volume rm "${volumes[@]}" >/dev/null || { sim_warn "Xoá volume thất bại."; failed=1; }
      fi
    fi
    if [[ -n "${rcpt[images]:-}" ]] && sim_confirm "Gỡ image do simulator tải: ${rcpt[images]}?"; then
      local image keep=""
      for image in ${rcpt[images]}; do
        if ! sim_dk image inspect "$image" >/dev/null 2>&1 || sim_dk rmi "$image" >/dev/null; then
          continue
        fi
        sim_warn "Không gỡ được $image."
        keep="${keep:+$keep }$image"
        failed=1
      done
      if [[ -n "$keep" ]]; then rcpt[images]="$keep"; else unset 'rcpt[images]'; fi
    fi
  fi

  local user="${rcpt[docker_group_added]:-}"
  if [[ -n "$user" ]] && sim_confirm "Gỡ $user khỏi group docker (do simulator thêm)?"; then
    if sudo gpasswd -d "$user" docker; then unset 'rcpt[docker_group_added]'; else failed=1; fi
  fi

  if [[ "${rcpt[docker_pkg]:-}" == docker.io ]]; then
    if (( opt_remove_docker )) || sim_confirm "Gỡ docker.io (do simulator cài)?"; then
      local leftovers=""
      if (( docker_ok )); then
        leftovers="$( { sim_dk ps -a --format '{{.Names}}'; sim_dk images --format '{{.Repository}}:{{.Tag}}'; } 2>/dev/null | sed '/^$/d' || true)"
      else
        leftovers="(không kiểm tra được vì Docker không truy cập được)"
      fi
      if [[ -n "$leftovers" ]]; then
        echo "Không gỡ docker.io vì vẫn còn container/image khác:" >&2
        printf '  %s\n' "$leftovers" >&2
        failed=1
      elif sim_apt_remove docker.io; then
        unset 'rcpt[docker_pkg]'
      else
        failed=1
      fi
    fi
  elif (( opt_remove_docker )); then
    echo "Docker không do simulator cài nên không gỡ."
  fi

  local key pkg
  for key in adb_pkg aapt_pkg kvm_pkg; do
    pkg="${rcpt[$key]:-}"
    [[ -n "$pkg" ]] || continue
    if sim_confirm "Gỡ gói $pkg (do simulator cài)?"; then
      if sim_apt_remove "$pkg"; then unset "rcpt[$key]"; else failed=1; fi
    fi
  done

  if [[ "${rcpt[kvm_modules_conf]:-}" == 1 ]]; then
    local conf="${SIM_MODULES_LOAD_DIR:-/etc/modules-load.d}/hqd-simulator-kvm.conf"
    if sim_confirm "Xoá $conf (tự nạp module KVM khi khởi động)?"; then
      if sudo rm -f "$conf"; then
        unset 'rcpt[kvm_modules_conf]'
        echo "Module KVM đang nạp được giữ nguyên; thay đổi có hiệu lực sau khi khởi động lại."
      else
        failed=1
      fi
    fi
  fi

  local apps
  apps="$(sim_apps_dir)"
  if [[ -d "$apps" ]]; then
    if rmdir "$apps" 2>/dev/null; then
      [[ -n "${SIMULATOR_APPS_DIR:-}" ]] || rmdir "$HQD_HOME/Simulator" 2>/dev/null || true
      echo "Đã xoá thư mục app trống: $apps"
    else
      echo "Giữ nguyên thư mục app (còn file của bạn): $apps"
    fi
  fi

  unset 'rcpt[docker_preexisting]'
  if (( ${#rcpt[@]} == 0 && failed == 0 )); then
    rm -rf "$sim_state_dir"
    echo "Đã gỡ xong."
    return 0
  fi
  if (( ${#rcpt[@]} )); then
    sim_receipt_write || return 1
    echo "Còn lại trong receipt: ${!rcpt[*]}"
  fi
  (( failed == 0 ))
}

sim_cmd_doctor() {
  local fails=0
  sim_report() {
    printf '%-4s %s: %s\n' "$1" "$2" "$3"
    [[ -n "${4:-}" ]] && echo "     Cách sửa: $4"
    [[ "$1" == FAIL ]] && fails=$((fails + 1))
    return 0
  }
  local os_release="${SIM_OS_RELEASE:-/etc/os-release}" cpuinfo="${SIM_CPUINFO:-/proc/cpuinfo}" cpu_ok=0
  if grep -Eq '^ID=.*ubuntu' "$os_release" 2>/dev/null; then
    sim_report OK "Hệ điều hành" "Ubuntu"
  else
    sim_report WARN "Hệ điều hành" "không phải Ubuntu, chưa được docker-android kiểm chứng" "Dùng Ubuntu (hoặc VM Ubuntu)"
  fi
  if grep -Eqw 'vmx|svm' "$cpuinfo" 2>/dev/null; then
    cpu_ok=1
    sim_report OK "CPU ảo hoá" "có vmx/svm"
  else
    sim_report FAIL "CPU ảo hoá" "không thấy vmx/svm" "Bật VT-x/AMD-V trong BIOS, hoặc nested virtualization nếu chạy trong VM/WSL2"
  fi
  if [[ -e "$sim_kvm" ]]; then
    sim_report OK "KVM" "$sim_kvm"
  elif (( cpu_ok )); then
    sim_report FAIL "KVM" "không có $sim_kvm" "hqd-toolkits simulator install"
  else
    sim_report FAIL "KVM" "không có $sim_kvm" "Bật ảo hoá trong BIOS trước"
  fi
  if command -v kvm-ok >/dev/null 2>&1; then
    local kvm_out
    if kvm_out="$(kvm-ok 2>&1)"; then
      sim_report OK "kvm-ok" "$(tail -n1 <<<"$kvm_out")"
    else
      sim_report WARN "kvm-ok" "$(tail -n1 <<<"$kvm_out")" "Xem hướng dẫn của kvm-ok"
    fi
  else
    sim_report WARN "kvm-ok" "chưa có" "hqd-toolkits simulator install (cài cpu-checker)"
  fi

  sim_receipt_read 2>/dev/null || true
  local docker_ok=0
  if ! command -v docker >/dev/null 2>&1; then
    sim_report FAIL "Docker" "chưa cài" "hqd-toolkits simulator install"
  elif sim_docker_ready quiet; then
    docker_ok=1
    if [[ "$sim_docker_mode" == direct ]]; then
      sim_report OK "Docker" "daemon chạy, dùng được không cần sudo"
    elif [[ -n "${rcpt[docker_group_added]:-}" ]]; then
      sim_report WARN "Docker" "chỉ dùng được qua sudo" "Đăng nhập lại để group docker có hiệu lực"
    else
      sim_report WARN "Docker" "chỉ dùng được qua sudo" "hqd-toolkits simulator install (thêm vào group docker)"
    fi
  else
    sim_report FAIL "Docker" "không kết nối được daemon" "sudo systemctl start docker"
  fi

  local -a names=()
  local line n env_out
  if (( docker_ok )); then
    local root avail
    root="$(sim_dk info --format '{{.DockerRootDir}}' 2>/dev/null || true)"
    avail="$(df -Pk "${root:-/}" 2>/dev/null | awk 'NR == 2 {print $4}' || true)"
    if [[ "$avail" =~ ^[0-9]+$ ]] && (( avail < 20 * 1024 * 1024 )); then
      sim_report WARN "Dung lượng" "còn $((avail / 1024 / 1024)) GB ở ${root:-/}" "Giải phóng ổ đĩa (mỗi image vài GB)"
    elif [[ "$avail" =~ ^[0-9]+$ ]]; then
      sim_report OK "Dung lượng" "còn $((avail / 1024 / 1024)) GB ở ${root:-/}"
    fi
    line="$(sim_container_names 2>/dev/null || true)"
    [[ -n "$line" ]] && mapfile -t names <<<"$line"
  fi

  local port_issue="" running_c="" problem
  for n in "${names[@]}"; do
    sim_inspect "$n" || continue
    if [[ "$i_state" == running ]]; then
      [[ -n "$running_c" ]] || running_c="$n"
    else
      for problem in "$(sim_port_problem "$i_port" "$n")" "$(sim_port_problem "$i_adb" "$n")"; do
        [[ -n "$problem" ]] && port_issue+="$i_name: $problem "
      done
    fi
    if [[ "$i_lan" == 1 ]]; then
      env_out="$(sim_dk inspect "$n" --format '{{range .Config.Env}}{{println .}}{{end}}' 2>/dev/null || true)"
      grep -q '^VNC_PASSWORD=.' <<<"$env_out" \
        || sim_report FAIL "Mật khẩu LAN" "$i_name mở noVNC ra LAN mà không có mật khẩu" "hqd-toolkits simulator refresh $i_flags sau khi đặt HQD_SIM_VNC_PASSWORD, hoặc start lại không có --lan"
    fi
  done
  if [[ -n "$port_issue" ]]; then
    sim_report WARN "Cổng" "$port_issue" "Dừng tiến trình giữ cổng hoặc start lại với --port/--adb-port"
  elif (( docker_ok )); then
    sim_report OK "Cổng" "không có xung đột"
  fi

  local drift="" image key
  [[ "${rcpt[docker_pkg]:-}" == docker.io ]] && ! dpkg -s docker.io >/dev/null 2>&1 && drift+="docker.io đã bị gỡ; "
  for key in adb_pkg aapt_pkg kvm_pkg; do
    [[ -n "${rcpt[$key]:-}" ]] && ! dpkg -s "${rcpt[$key]}" >/dev/null 2>&1 && drift+="${rcpt[$key]} đã bị gỡ; "
  done
  if (( docker_ok )); then
    for image in ${rcpt[images]:-}; do
      sim_dk image inspect "$image" >/dev/null 2>&1 || drift+="image $image đã mất; "
    done
  fi
  if [[ "${rcpt[kvm_modules_conf]:-}" == 1 && ! -e "${SIM_MODULES_LOAD_DIR:-/etc/modules-load.d}/hqd-simulator-kvm.conf" ]]; then
    drift+="file tự nạp KVM đã mất; "
  fi
  if [[ -n "$drift" ]]; then
    sim_report WARN "Receipt" "${drift%; }" "Chạy lại hqd-toolkits simulator install"
  elif [[ -f "$sim_receipt" ]]; then
    sim_report OK "Receipt" "khớp với máy"
  else
    sim_report OK "Receipt" "chưa có (chưa chạy install)"
  fi

  local adb_at="" aapt_at=""
  if [[ -n "$running_c" ]] && sim_inspect "$running_c"; then
    sim_adb_port="$i_adb"
    sim_adb_detect "$running_c" 2>/dev/null && adb_at="$sim_adb_where"
    sim_aapt_tool "$running_c" && aapt_at="$sim_aapt_where"
  else
    command -v adb >/dev/null 2>&1 && adb_at=host
    if command -v aapt2 >/dev/null 2>&1; then aapt_at=host:aapt2; elif command -v aapt >/dev/null 2>&1; then aapt_at=host:aapt; fi
  fi
  local scope=""
  [[ -n "$running_c" ]] || scope=" (chưa có thiết bị chạy để kiểm tra image)"
  if [[ -n "$adb_at" && -n "$aapt_at" ]]; then
    sim_report OK "Công cụ install_app" "adb: $adb_at, aapt: $aapt_at$scope"
  else
    sim_report WARN "Công cụ install_app" "adb: ${adb_at:-không có}, aapt: ${aapt_at:-không có}$scope" "hqd-toolkits simulator install"
  fi

  (( fails == 0 ))
}

sim_install_kvm() {
  local cpuinfo="${SIM_CPUINFO:-/proc/cpuinfo}" module=""
  local conf="${SIM_MODULES_LOAD_DIR:-/etc/modules-load.d}/hqd-simulator-kvm.conf"
  if grep -qw vmx "$cpuinfo" 2>/dev/null; then
    module=kvm_intel
  elif grep -qw svm "$cpuinfo" 2>/dev/null; then
    module=kvm_amd
  fi
  if [[ -z "$module" ]]; then
    sim_warn "CPU không báo hỗ trợ ảo hoá (vmx/svm). Bật VT-x/AMD-V trong BIOS, hoặc nested virtualization nếu đang chạy trong VM/WSL2."
  elif [[ -e "$sim_kvm" ]]; then
    echo "KVM: OK ($sim_kvm)"
  elif sim_confirm "Chưa có $sim_kvm. Nạp module $module và bật tự nạp khi khởi động?"; then
    if ! sudo modprobe "$module"; then
      sim_warn "Không nạp được $module. Kiểm tra ảo hoá trong BIOS."
    elif printf '%s\n' "$module" | sudo tee "$conf" >/dev/null && [[ -e "$sim_kvm" ]]; then
      sim_receipt_set kvm_modules_conf 1 || return 1
      echo "KVM: đã nạp $module, tự nạp khi khởi động qua $conf"
    else
      sudo rm -f "$conf"
      sim_warn "Đã nạp $module nhưng vẫn chưa có $sim_kvm (thường do ảo hoá bị tắt trong BIOS)."
    fi
  else
    sim_warn "Bỏ qua KVM; simulator start sẽ cần $sim_kvm."
  fi
  if command -v kvm-ok >/dev/null 2>&1; then
    return 0
  fi
  if sim_confirm "Cài cpu-checker (lệnh kvm-ok để kiểm tra KVM)?"; then
    sim_apt_install cpu-checker || { sim_fail "Cài cpu-checker thất bại."; return 1; }
    sim_receipt_set kvm_pkg cpu-checker || return 1
  else
    sim_warn "Bỏ qua cpu-checker."
  fi
}

sim_cmd_install() {
  command -v apt-get >/dev/null 2>&1 || { sim_fail "install chỉ hỗ trợ Linux có apt-get; hãy cài Docker thủ công."; return 1; }
  command -v sudo >/dev/null 2>&1 || { sim_fail "Cần sudo để chạy install."; return 1; }
  local os_release="${SIM_OS_RELEASE:-/etc/os-release}"
  if ! grep -Eq '^(ID|ID_LIKE)=.*(ubuntu|debian)' "$os_release" 2>/dev/null; then
    sim_warn "Hệ điều hành chưa được kiểm chứng (docker-android hỗ trợ Ubuntu); vẫn tiếp tục."
  fi
  sim_receipt_read || return 1
  sim_install_kvm || return 1

  if command -v docker >/dev/null 2>&1; then
    echo "Docker: đã có, không thay đổi."
    if [[ -z "${rcpt[docker_pkg]:-}" && -z "${rcpt[docker_preexisting]:-}" ]]; then
      sim_receipt_set docker_preexisting 1 || return 1
    fi
  elif sim_confirm "Docker chưa được cài. Cài docker.io qua apt?"; then
    sim_apt_install docker.io || { sim_fail "Cài docker.io thất bại."; return 1; }
    sim_receipt_set docker_pkg docker.io || return 1
  else
    sim_fail "Cần Docker để chạy simulator; đã dừng install."
    return 1
  fi

  local user
  user="$(id -un)"
  if id -nG "$user" 2>/dev/null | tr ' ' '\n' | grep -qx docker; then
    :
  elif [[ "${rcpt[docker_group_added]:-}" == "$user" ]]; then
    echo "User $user đã được thêm vào group docker; đăng nhập lại để có hiệu lực."
  elif sim_confirm "Thêm $user vào group docker? (group docker có quyền tương đương root)"; then
    sudo usermod -aG docker "$user" || { sim_fail "usermod thất bại."; return 1; }
    sim_receipt_set docker_group_added "$user" || return 1
    echo "Đã thêm $user vào group docker. Đăng nhập lại để có hiệu lực; trước đó lệnh dùng sudo docker."
  else
    echo "Không thêm vào group docker; simulator sẽ dùng sudo docker."
  fi

  local base image images="${rcpt[images]:-}"
  local -a wanted=()
  base="$(sim_image 0)"
  wanted=("$base")
  (( opt_playstore )) && wanted+=("$(sim_image 1)")
  for image in "${wanted[@]}"; do
    local existed=0
    sim_dk image inspect "$image" >/dev/null 2>&1 && existed=1
    sim_dk pull "$image" || { sim_fail "Không tải được $image."; return 1; }
    if (( ! existed )) && [[ " $images " != *" $image "* ]]; then
      images="${images:+$images }$image"
      sim_receipt_set images "$images" || return 1
    fi
  done

  local apps
  apps="$(sim_apps_dir)"
  mkdir -p "$apps" || { sim_fail "Không tạo được $apps."; return 1; }
  echo "Thư mục app: $apps"

  local probe image_adb="" image_aapt=""
  if probe="$(sim_dk run --rm --entrypoint sh "$base" -c \
    'printf "adb=%s\n" "$(command -v adb || ls "$ANDROID_HOME/platform-tools/adb" 2>/dev/null)"; printf "aapt2=%s\n" "$(command -v aapt2 || ls -1 "$ANDROID_HOME"/build-tools/*/aapt2 2>/dev/null | sort -V | tail -n1)"' 2>/dev/null)"; then
    image_adb="$(sed -n 's/^adb=//p' <<<"$probe" | head -n1)"
    image_aapt="$(sed -n 's/^aapt2=//p' <<<"$probe" | head -n1)"
  else
    sim_warn "Không dò được công cụ trong image; coi như image không có adb/aapt2."
  fi
  echo "adb trong image: ${image_adb:-không có}"
  echo "aapt2 trong image: ${image_aapt:-không có}"
  if [[ -z "$image_adb" ]] && ! command -v adb >/dev/null 2>&1; then
    if sim_confirm "Image không có adb. Cài adb trên máy này qua apt?"; then
      sim_apt_install adb || { sim_fail "Cài adb thất bại."; return 1; }
      sim_receipt_set adb_pkg adb || return 1
    else
      sim_warn "Không có adb: install_app sẽ không chạy được."
    fi
  fi
  if [[ -z "$image_aapt" ]] && ! command -v aapt2 >/dev/null 2>&1 && ! command -v aapt >/dev/null 2>&1; then
    if sim_confirm "Image không có aapt2. Cài aapt trên máy này qua apt?"; then
      sim_apt_install aapt || { sim_fail "Cài aapt thất bại."; return 1; }
      sim_receipt_set aapt_pkg aapt || return 1
    else
      sim_warn "Không có aapt: install_app sẽ không đọc được package name."
    fi
  fi
  echo "Hoàn tất. Chạy: hqd-toolkits simulator start"
}
