@echo off
rem Double-click: runs the one-time setup for "Margo copy to NAS" as administrator.
powershell -NoProfile -Command "Start-Process powershell -Verb RunAs -ArgumentList '-NoProfile -ExecutionPolicy Bypass -File C:\MargoRenders\tools\setup-copy-to-nas.ps1'"
