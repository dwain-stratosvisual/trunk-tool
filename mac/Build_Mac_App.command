#!/bin/bash
# Makes "Trunk Tool.app" next to this file, so you can keep it in the Dock.
# Keep the app in this mac folder (it looks for ../shows next to it).
DIR="$(cd "$(dirname "$0")" && pwd)"
osacompile -l JavaScript -o "$DIR/Trunk Tool.app" "$DIR/TrunkTool.js" && echo "Made: $DIR/Trunk Tool.app"
read -r -p "Press Enter to close"
