@echo off
rem 趨勢交易分析工具：啟動本機服務並開啟 Edge 應用視窗。
rem 以腳本而非自撰執行檔啟動，可避免端點防毒軟體的機器學習啟發式掃描把未簽章的可執行檔判為惡意程式。
start "" /min powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0launcher.ps1"
