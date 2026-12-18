#!/bin/bash
# Trunk Tool for macOS - double-click in Finder (first time: right-click > Open > Open)
DIR="$(cd "$(dirname "$0")" && pwd)"
osascript -l JavaScript "$DIR/TrunkTool.js" "$DIR"
