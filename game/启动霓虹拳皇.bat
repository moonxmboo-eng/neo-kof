@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo ============================================
echo   NEON KOF: WING  //  霓虹拳皇 街机格斗
echo ============================================
where node >nul 2>nul
if errorlevel 1 (
  echo 需要 Node.js 22.12 或更新版本。
  pause
  exit /b 1
)
node "%~dp0serve.mjs" --open %*
if errorlevel 1 pause
