@echo off
rem Trunk Tool - put the adapter back to a normal adapter (internet), no window
powershell -NoProfile -ExecutionPolicy Bypass -Command "Start-Process powershell -Verb RunAs -ArgumentList '-NoProfile -ExecutionPolicy Bypass -File \"%~dp0TrunkTool.ps1\" -Mode Normal'"
