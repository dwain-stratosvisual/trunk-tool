@echo off
rem Trunk Tool - opens the window (asks for Administrator)
powershell -NoProfile -ExecutionPolicy Bypass -Command "Start-Process powershell -Verb RunAs -ArgumentList '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File \"%~dp0TrunkTool.ps1\"'"
