@echo off
rem Trunk Tool - turn the trunk OFF (adapter back to normal / internet), no window
powershell -NoProfile -ExecutionPolicy Bypass -Command "Start-Process powershell -Verb RunAs -ArgumentList '-NoProfile -ExecutionPolicy Bypass -File \"%~dp0engine.ps1\" -Action Normal'"
