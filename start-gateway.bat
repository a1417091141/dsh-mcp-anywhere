@echo off
cd /d "%~dp0"
setlocal
set "NODE="
where node >nul 2>nul && set "NODE=node"
if not defined NODE (
  for %%D in ("D:\DeepSeek Harness" "C:\Program Files\DeepSeek Harness" "%LOCALAPPDATA%\Programs\DeepSeek Harness") do (
    if exist "%%~D\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" set "NODE=%%~D\resources\runtime\primary-runtime\dependencies\node\bin\node.exe"
  )
)
if not defined NODE (
  echo [ERROR] Node.js not found. Install Node.js or DSH first.
  pause
  exit /b 1
)
if not defined DSH_MCP_PORT set DSH_MCP_PORT=8787
if not defined DSH_MCP_HOST set DSH_MCP_HOST=0.0.0.0
echo Starting dsh-mcp-anywhere gateway (standalone, no DSH needed)...
echo MCP URL: http://127.0.0.1:%DSH_MCP_PORT%/mcp
echo Token file: %USERPROFILE%\.dsh\dsh-mcp-anywhere\token.txt
echo Close this window to stop the gateway.
echo.
"%NODE%" server.js
pause
