#!/usr/bin/env bash
# NEON Studio · Live en Linux — instalación única.
#  1) Dependencias (libusb + GStreamer)  2) Regla udev (sin root)  3) qvh (si no viene incluido)
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
say() { printf '\033[38;2;0;240;255m▸\033[0m %s\n' "$*"; }

if command -v apt-get >/dev/null; then
  say "Instalando dependencias (apt)…"
  sudo apt-get update -qq
  sudo apt-get install -y -qq libusb-1.0-0 gstreamer1.0-plugins-base gstreamer1.0-plugins-good gstreamer1.0-plugins-bad usbmuxd
elif command -v dnf >/dev/null; then
  sudo dnf install -y libusb1 gstreamer1-plugins-base gstreamer1-plugins-good gstreamer1-plugins-bad-free usbmuxd
elif command -v pacman >/dev/null; then
  sudo pacman -S --needed --noconfirm libusb gst-plugins-base gst-plugins-good gst-plugins-bad usbmuxd
fi

say "Regla udev para el iPhone…"
sudo install -m 0644 "$here/99-neon-iphone.rules" /etc/udev/rules.d/99-neon-iphone.rules
sudo udevadm control --reload-rules && sudo udevadm trigger --subsystem-match=usb || true

if ! command -v qvh >/dev/null && [ ! -x "$here/../bin/qvh" ]; then
  say "qvh no encontrado: compilando desde el código fuente (requiere Go ≥ 1.20)…"
  if ! command -v go >/dev/null; then echo "Instala Go (https://go.dev/dl) y vuelve a ejecutar este script."; exit 1; fi
  if command -v apt-get >/dev/null; then sudo apt-get install -y -qq libusb-1.0-0-dev libgstreamer1.0-dev libgstreamer-plugins-base1.0-dev pkg-config git; fi
  tmp="$(mktemp -d)"
  git clone --depth 1 https://github.com/danielpaulus/quicktime_video_hack "$tmp/qvh"
  (cd "$tmp/qvh" && go build -o qvh .)
  sudo install -m 0755 "$tmp/qvh/qvh" /usr/local/bin/qvh
  rm -rf "$tmp"
fi

say "Listo. Desconecta y vuelve a conectar el iPhone, desbloquéalo y pulsa «Confiar»."
