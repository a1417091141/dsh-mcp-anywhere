@echo off
cd /d "%~dp0"
setlocal EnableDelayedExpansion

rem ============================================================
rem  CONFIG - edit these values to change gateway settings
rem ============================================================
set DSH_MCP_PORT=8787
set DSH_MCP_HOST=0.0.0.0
set DSH_MCP_TIMEOUT_MS=120000
set DSH_MCP_MAX_BYTES=10485760
set DSH_MCP_DANGER_POLICY=allow
set DSH_MCP_CURSOR_INDICATOR=1
rem set DSH_MCP_BROWSER_HEADLESS=1
rem ============================================================

rem Find a Node runtime: system node first, then DSH bundled node
set "NODE="
where node >nul 2>nul && set "NODE=node"
if not defined NODE (
  for %%D in ("D:\DeepSeek Harness" "C:\Program Files\DeepSeek Harness" "%LOCALAPPDATA%\Programs\DeepSeek Harness") do (
    if exist "%%~D\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" set "NODE=%%~D\resources\runtime\primary-runtime\dependencies\node\bin\node.exe"
  )
)
if not defined NODE (
  echo [ERROR] Node.js not found. Install Node.js or DSH first.
  set /p OPEN_DL=Open Node.js download page? [Y/N]
  if /i "!OPEN_DL!"=="Y" start https://nodejs.org/zh-cn/download
  pause
  exit /b 1
)

rem Optional args: autostart-on / autostart-off
if /i "%~1"=="autostart-on" (
  schtasks /Create /F /TN DshMcpAnywhereBoot /TR "cmd /c \"%~f0\"" /SC ONLOGON /RL LIMITED
  echo Autostart enabled.
  pause
  exit /b 0
)
if /i "%~1"=="autostart-off" (
  schtasks /Delete /F /TN DshMcpAnywhereBoot
  echo Autostart disabled.
  pause
  exit /b 0
)

rem Update check (best effort, never blocks startup)
"%NODE%" -e "const v=require('./package.json').version;fetch('https://api.github.com/repos/a1417091141/dsh-mcp-anywhere/releases/latest',{headers:{'User-Agent':'dsh-mcp-anywhere'}}).then(r=>r.json()).then(j=>{const t=(j.tag_name||'').replace(/^v/,'');if(t&&t!==v)console.log('[UPDATE] New version v'+t+' available (current v'+v+'): '+j.html_url)}).catch(()=>{})" 2>nul

rem Port check
netstat -ano | findstr /r /c:":%DSH_MCP_PORT% .*LISTENING" >nul
if not errorlevel 1 (
  echo [ERROR] Port %DSH_MCP_PORT% is already in use. Gateway may already be running.
  pause
  exit /b 1
)

echo Starting dsh-mcp-anywhere gateway (standalone, no DSH needed)...
echo MCP URL (local): http://127.0.0.1:%DSH_MCP_PORT%/mcp
for /f "tokens=2 delims=:" %%A in ('ipconfig ^| findstr /c:"IPv4"') do echo MCP URL (LAN):   http://%%A:%DSH_MCP_PORT%/mcp
echo Token file: %USERPROFILE%\.dsh\dsh-mcp-anywhere\token.txt
echo Close this window to stop. Gateway auto-restarts on crash.
echo GitHub: https://github.com/a1417091141/dsh-mcp-anywhere  ^(star us if it helps!^)
echo.

:loop
"%NODE%" server.js
echo [WARN] Gateway exited, restarting in 3 seconds... (Ctrl+C to stop)
timeout /t 3 >nul
goto loop
