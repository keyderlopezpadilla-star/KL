#!/usr/bin/env bash
# Genera el instalador de Windows desde Linux sin Wine:
#   1) electron-builder empaqueta la app (win-unpacked + portable)
#   2) makensis compila build/installer.nsi (el desinstalador se crea al instalar)
set -euo pipefail
cd "$(dirname "$0")/.."
VERSION=$(node -p "require('./package.json').version")
npm run build:cli
npm run build
npx electron-builder --win portable --x64 --publish never
NSIS_ROOT=$(dirname "$(find ~/.cache/electron-builder -path '*nsis-3*/linux/makensis' | head -1)")/..
NSISDIR="$NSIS_ROOT" "$NSIS_ROOT/linux/makensis" -V2 -DVERSION="$VERSION" build/installer.nsi
ls -lh release/*.exe
