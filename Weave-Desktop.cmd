@echo off
chcp 65001 >nul
cd /d "%~dp0"
for /f "delims=" %%F in ('dir /b /o-d "dist\Weave-*-win-x64.exe" 2^>nul') do (
  start "" "dist\%%F"
  exit /b 0
)
echo [Weave] Desktop exe not found in dist\. Run "npm run dist:win" first.
pause
exit /b 1
