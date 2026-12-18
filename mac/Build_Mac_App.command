#!/bin/bash
# Makes "Trunk Tool.app" (a normal Mac app) and puts it in /Applications.
# The shows in ../shows are copied into the app; after that it runs on its own.
DIR="$(cd "$(dirname "$0")" && pwd)"
OUT="${1:-/Applications}"
APP="$OUT/Trunk Tool.app"
rm -rf "$APP"
osacompile -l JavaScript -s -o "$APP" "$DIR/TrunkTool.js" || { read -r -p "Build failed. Press Enter to close"; exit 1; }
mkdir -p "$APP/Contents/Resources/shows"
cp "$DIR/../shows/"*.json "$APP/Contents/Resources/shows/" 2>/dev/null
/usr/libexec/PlistBuddy -c "Set :CFBundleName Trunk Tool" "$APP/Contents/Info.plist"
/usr/libexec/PlistBuddy -c "Add :CFBundleIdentifier string com.stratosvisual.trunktool" "$APP/Contents/Info.plist" 2>/dev/null
/usr/libexec/PlistBuddy -c "Add :NSHighResolutionCapable bool true" "$APP/Contents/Info.plist" 2>/dev/null
codesign --force --deep -s - "$APP" 2>/dev/null
xattr -dr com.apple.quarantine "$APP" 2>/dev/null
echo "Made: $APP"
[ -t 0 ] && read -r -p "Press Enter to close"
exit 0
