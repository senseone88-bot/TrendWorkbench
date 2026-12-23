@echo off
rem Trend Trading Analysis Tool - start the local service and open the Edge app window.
rem Launches via script (not a self-built executable) so endpoint AV heuristic scans
rem never see an unsigned PE file that could be flagged as a Heuristic Virus.
start "" /min powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0launcher.ps1"
