#!/bin/zsh
# Gera "Onigiri.app" (painel numa janela própria) e instala em /Applications
set -e
cd "$(dirname "$0")"
ROOT=$PWD
(cd app && swift build -c release)
APP="$ROOT/build/Onigiri.app"
rm -rf "$APP"; mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp app/.build/release/Onigiri "$APP/Contents/MacOS/Onigiri"
if [ ! -f build/AppIcon.icns ]; then
  swift tools/icon.swift build/AppIcon.iconset tools/mascot.png && iconutil -c icns build/AppIcon.iconset -o build/AppIcon.icns
fi
cp build/AppIcon.icns "$APP/Contents/Resources/AppIcon.icns"
cat > "$APP/Contents/Info.plist" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>Onigiri</string>
  <key>CFBundleDisplayName</key><string>Onigiri</string>
  <key>CFBundleIdentifier</key><string>dev.onigiri.mac</string>
  <key>CFBundleExecutable</key><string>Onigiri</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>LSMinimumSystemVersion</key><string>26.0</string>
  <key>LSApplicationCategoryType</key><string>public.app-category.business</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSHumanReadableCopyright</key><string>Onigiri</string>
</dict></plist>
PL
xattr -cr "$APP"
codesign --force --deep -s - "$APP"
pkill -x Onigiri 2>/dev/null || true
rm -rf "/Applications/Onigiri.app"
cp -R "$APP" "/Applications/Onigiri.app"
echo "ok: /Applications/Onigiri.app"
