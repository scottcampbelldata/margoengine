@echo off
rem Double-click on the dev PC: repairs SSH for the lanes (asks before each step, runs as administrator).
powershell -NoProfile -Command "Start-Process powershell -Verb RunAs -ArgumentList '-NoProfile -ExecutionPolicy Bypass -File \"%~dp0fix-dev-ssh.ps1\"'"
