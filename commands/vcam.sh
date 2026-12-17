#!/usr/bin/env bash
DESCRIPTION="Phát video qua camera ảo v4l2loopback trên Linux"

run() {
  local dir="${VCAM_DIR:-$HQD_HOME/VCam}" dev="/dev/video0"
  local width=1280 height=720 fps=30 run_dir="${VCAM_RUN_DIR:-/tmp/vcam}"
  local fifo="$run_dir/pipe" log="$run_dir/log"

  vcam_pid_alive() {
    [[ "$1" =~ ^([2-9]|[1-9][0-9]+)$ ]] || return 1
    if [[ -r "/proc/$1/stat" ]]; then
      local stat; stat=$(cat "/proc/$1/stat" 2>/dev/null) || return 1
      [[ "$stat" =~ \)\ Z ]] && return 1
      return 0
    fi
    kill -0 "$1" 2>/dev/null
  }

  vcam_kill_pid() {
    [[ -f "$1" ]] || return 0
    local pid; pid=$(<"$1")
    [[ "$pid" =~ ^([2-9]|[1-9][0-9]+)$ ]] || { echo "PID không hợp lệ trong $1: $pid" >&2; return 1; }
    kill "$pid" 2>/dev/null || true
    local attempt
    for ((attempt = 0; attempt < 40; attempt++)); do
      vcam_pid_alive "$pid" || break
      sleep 0.05
    done
    if vcam_pid_alive "$pid"; then
      kill -KILL "$pid" 2>/dev/null || true
      for ((attempt = 0; attempt < 20; attempt++)); do
        vcam_pid_alive "$pid" || break
        sleep 0.05
      done
    fi
    if vcam_pid_alive "$pid"; then
      echo "Không dừng được PID $pid (pidfile: $1)." >&2
      return 1
    fi
    rm -f "$1"
  }

  vcam_prepare_source() {
    source_type=file
    source_value="${1:-}"
    if [[ "$source_value" == --color ]]; then
      [[ $# -eq 2 && -n "$2" ]] || { echo "Dùng: --color <tên màu hoặc #RRGGBB>" >&2; return 1; }
      source_type=color
      source_value="$2"
      if [[ "$source_value" =~ ^#[[:xdigit:]]{6}$ ]]; then
        source_value="0x${source_value:1}"
      elif [[ ! "$source_value" =~ ^[[:alpha:]]+$ && ! "$source_value" =~ ^0x[[:xdigit:]]{6}$ ]]; then
        echo "Màu không hợp lệ: $2" >&2; return 1
      fi
      if ! ffmpeg -v error -f lavfi -i "color=c=$source_value:s=2x2:r=1" -frames:v 1 -f null - >/dev/null 2>&1; then
        echo "Màu không hợp lệ hoặc FFmpeg không thể tạo màu: $2" >&2; return 1
      fi
    else
      [[ $# -le 1 && -n "$source_value" ]] || { echo "Cần truyền file video hoặc --color <màu>." >&2; return 1; }
      [[ -f "$source_value" ]] || source_value="$dir/$source_value"
      [[ -f "$source_value" ]] || { echo "Không thấy file: $1" >&2; return 1; }
    fi
  }

  vcam_start_decoder() {
    [[ -p "$fifo" ]] && [[ -f "$run_dir/output.pid" ]] && kill -0 "$(<"$run_dir/output.pid")" 2>/dev/null || {
      echo "Camera chưa chạy. Dùng: hqd-toolkits vcam start [file]" >&2; return 1;
    }
    vcam_kill_pid "$run_dir/decoder.pid" || return 1
    if [[ "$source_type" == color ]]; then
      setsid ffmpeg -nostdin -loglevel error -re -f lavfi \
        -i "color=c=$source_value:s=${width}x${height}:r=$fps" -pix_fmt yuv420p \
        -f rawvideo pipe:1 > "$fifo" 2>>"$log" < /dev/null &
      source_value="--color $source_value"
    else
      setsid ffmpeg -nostdin -loglevel error -stream_loop -1 -re -i "$source_value" -an \
        -vf "scale=$width:$height:force_original_aspect_ratio=decrease,pad=$width:$height:(ow-iw)/2:(oh-ih)/2,fps=$fps,format=yuv420p" \
        -f rawvideo pipe:1 > "$fifo" 2>>"$log" < /dev/null &
    fi
    echo $! > "$run_dir/decoder.pid"
    echo "$source_value" > "$run_dir/current"
    echo "Đang phát: $source_value"
  }

  case "${1:-}" in
    --help|-h|'')
      cat <<'HELP'
Usage: hqd-toolkits vcam {--install|--status|--load-module|start [file|--color <màu>]|set <file|--color <màu>>|now|list|stop}

--install      Cài dependencies trên Linux dùng apt-get và tạo thư mục video.
--status       Kiểm tra dependencies và hiển thị thư mục video.
--load-module  Gỡ rồi nạp v4l2loopback cho /dev/video0 (cần sudo).
start [file]   Phát video, mặc định là 1.mp4; dùng --color <màu> để phát màu.
set <file>     Đổi video hoặc dùng --color <màu> khi camera đang chạy.
now            Hiển thị video hiện tại.
list           Liệt kê các file mp4 trong thư mục video.
stop           Dừng các tiến trình camera.

VCAM_DIR mặc định là $HQD_HOME/VCam (thường là ~/.hqd/VCam); VCAM_RUN_DIR mặc định là /tmp/vcam.
HELP
      ;;
    --install)
      if [[ "$(uname -s)" != Linux ]] || ! command -v apt-get >/dev/null 2>&1; then
        echo "Cài tự động chỉ hỗ trợ Linux có apt-get; hãy cài dependencies thủ công." >&2
        return 1
      fi
      if ! command -v sudo >/dev/null 2>&1; then
        echo "Cần cài sudo trước khi chạy --install." >&2
        return 1
      fi
      sudo apt-get update || return 1
      sudo apt-get install -y ffmpeg util-linux kmod v4l2loopback-dkms "linux-headers-$(uname -r)" || return 1
      mkdir -p "$dir" || return 1
      echo "Thư mục video: $dir"
      ;;
    --status)
      local missing=0 tool
      for tool in ffmpeg setsid sudo modprobe; do
        if command -v "$tool" >/dev/null 2>&1; then
          echo "$tool: OK"
        else
          echo "$tool: thiếu"; missing=1
        fi
      done
      if command -v modinfo >/dev/null 2>&1 && modinfo v4l2loopback >/dev/null 2>&1; then
        echo "v4l2loopback: OK"
      else
        echo "v4l2loopback: không tìm thấy (cần modinfo để kiểm tra)"; missing=1
      fi
      [[ -e "$dev" ]] && echo "$dev: có" || echo "$dev: chưa có"
      echo "Thư mục video: $dir"
      return "$missing"
      ;;
    --load-module)
      sudo modprobe -r v4l2loopback || return $?
      sudo modprobe v4l2loopback devices=1 video_nr=0 card_label=VCam exclusive_caps=1
      ;;
    start)
      local source_type source_value
      shift
      if [[ $# -eq 0 ]]; then set -- 1.mp4; fi
      vcam_prepare_source "$@" || return 1
      mkdir -p "$run_dir"
      [[ -f "$run_dir/output.pid" ]] && kill -0 "$(<"$run_dir/output.pid")" 2>/dev/null && {
        echo "Đã chạy rồi. Dùng: hqd-toolkits vcam set <file>" >&2; return 1;
      }
      rm -f "$fifo"; mkfifo "$fifo"
      setsid sleep infinity <> "$fifo" &
      echo $! > "$run_dir/holder.pid"
      setsid ffmpeg -nostdin -loglevel error -f rawvideo -pix_fmt yuv420p \
        -video_size "${width}x${height}" -framerate "$fps" -i "$fifo" \
        -vcodec rawvideo -pix_fmt yuv420p -f v4l2 "$dev" 2>>"$log" < /dev/null &
      echo $! > "$run_dir/output.pid"
      sleep 0.5
      if ! vcam_start_decoder; then
        vcam_kill_pid "$run_dir/holder.pid"
        vcam_kill_pid "$run_dir/output.pid"
        rm -f "$fifo"
        return 1
      fi
      ;;
    set)
      local source_type source_value
      shift
      vcam_prepare_source "$@" || return 1
      vcam_start_decoder
      ;;
    now) cat "$run_dir/current" ;;
    list) ls -1 "$dir"/*.mp4 ;;
    stop)
      local stop_status=0
      vcam_kill_pid "$run_dir/decoder.pid" || stop_status=1
      vcam_kill_pid "$run_dir/holder.pid" || stop_status=1
      vcam_kill_pid "$run_dir/output.pid" || stop_status=1
      rm -f "$fifo" "$run_dir/current"
      if ((stop_status)); then
        echo "Dừng camera chưa hoàn tất; kiểm tra các pidfile còn lại." >&2
        return 1
      fi
      echo "Đã dừng."
      ;;
    *) echo "Thao tác không hợp lệ. Dùng: hqd-toolkits vcam --help" >&2; return 1 ;;
  esac
}
