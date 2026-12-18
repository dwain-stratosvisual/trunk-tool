@echo off
rem Trunk Tool - apply the saved trunk settings, no window
powershell -NoProfile -ExecutionPolicy Bypass -Command "Start-Process powershell -Verb RunAs -ArgumentList '-NoProfile -ExecutionPolicy Bypass -File \"%~dp0TrunkTool.ps1\" -Mode Trunk'"
