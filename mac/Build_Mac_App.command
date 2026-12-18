#!/bin/bash
# Makes "Trunk Tool.app" (a normal Mac app) and puts it in /Applications.
# The shows in ../shows are copied into the app; after that it runs on its own.
#   Build_Mac_App.command [folder] [--dmg]    --dmg also makes "TrunkTool-<version>.dmg" (drag-to-Applications) in that folder
DIR="$(cd "$(dirname "$0")" && pwd)"
OUT="${1:-/Applications}"
DMG="$2"
APP="$OUT/Trunk Tool.app"
rm -rf "$APP"
osacompile -l JavaScript -s -o "$APP" "$DIR/TrunkTool.js" || { read -r -p "Build failed. Press Enter to close"; exit 1; }
mkdir -p "$APP/Contents/Resources/shows"
cp "$DIR/../shows/"*.json "$APP/Contents/Resources/shows/" 2>/dev/null
/usr/libexec/PlistBuddy -c "Set :CFBundleName Trunk Tool" "$APP/Contents/Info.plist"
# App icon (icon/icon.png -> applet.icns; drop the default script icon)
ICON="$DIR/../icon/icon.png"
if [ -f "$ICON" ]; then
  SET="$(mktemp -d)/icon.iconset"; mkdir -p "$SET"
  for sz in 16 32 128 256 512; do
    sips -z $sz $sz "$ICON" --out "$SET/icon_${sz}x${sz}.png" >/dev/null
    sips -z $((sz*2)) $((sz*2)) "$ICON" --out "$SET/icon_${sz}x${sz}@2x.png" >/dev/null
  done
  iconutil -c icns "$SET" -o "$APP/Contents/Resources/applet.icns"
  rm -f "$APP/Contents/Resources/Assets.car"
  /usr/libexec/PlistBuddy -c "Delete :CFBundleIconName" "$APP/Contents/Info.plist" 2>/dev/null
  /usr/libexec/PlistBuddy -c "Set :CFBundleIconFile applet" "$APP/Contents/Info.plist" 2>/dev/null || /usr/libexec/PlistBuddy -c "Add :CFBundleIconFile string applet" "$APP/Contents/Info.plist"
fi
/usr/libexec/PlistBuddy -c "Add :CFBundleIdentifier string com.stratosvisual.trunktool" "$APP/Contents/Info.plist" 2>/dev/null
/usr/libexec/PlistBuddy -c "Add :NSHighResolutionCapable bool true" "$APP/Contents/Info.plist" 2>/dev/null
codesign --force --deep -s - "$APP" 2>/dev/null
touch "$APP"   # make Finder pick up the new icon
xattr -dr com.apple.quarantine "$APP" 2>/dev/null
echo "Made: $APP"
if [ "$DMG" = "--dmg" ]; then
  V="$(cat "$DIR/../VERSION" 2>/dev/null || echo dev)"
  STAGE="$(mktemp -d)/Trunk Tool"; mkdir -p "$STAGE"
  cp -R "$APP" "$STAGE/" && ln -s /Applications "$STAGE/Applications"
  hdiutil create -volname "Trunk Tool" -srcfolder "$STAGE" -ov -format UDZO "$OUT/TrunkTool-$V.dmg" >/dev/null && echo "Made: $OUT/TrunkTool-$V.dmg"
  rm -rf "$(dirname "$STAGE")"
fi
[ -t 0 ] && read -r -p "Press Enter to close"
exit 0
