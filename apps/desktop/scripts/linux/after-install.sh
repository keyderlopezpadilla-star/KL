#!/bin/sh
# Instalado por el paquete .deb: regla udev para Live (iPhone por USB sin root).
RULE_SRC="/opt/NEON Studio/resources/linux/99-neon-iphone.rules"
if [ -f "$RULE_SRC" ]; then
  install -m 0644 "$RULE_SRC" /etc/udev/rules.d/99-neon-iphone.rules
  udevadm control --reload-rules 2>/dev/null || true
  udevadm trigger --subsystem-match=usb 2>/dev/null || true
fi
exit 0
