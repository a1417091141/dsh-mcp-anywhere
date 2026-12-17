@echo off
cd /d "%~dp0"
setlocal EnableDelayedExpansion

rem ============================================================
rem  配置区 - 改这里的值即可修改网关设置，保存后重新启动生效
rem ============================================================
set DSH_MCP_PORT=8787
set DSH_MCP_HOST=0.0.0.0
set DSH_MCP_TIMEOUT_MS=120000
set DSH_MCP_MAX_BYTES=10485760
set DSH_MCP_DANGER_POLICY=allow
set DSH_MCP_CURSOR_INDICATOR=1
rem set DSH_MCP_BROWSER_HEADLESS=1
rem ============================================================

rem 查找 Node 运行时：先系统 Node，再 DSH 自带 node.exe
set "NODE="
where node >nul 2>nul && set "NODE=node"
if not defined NODE (
  for %%D in ("D:\DeepSeek Harness" "C:\Program Files\DeepSeek Harness" "%LOCALAPPDATA%\Programs\DeepSeek Harness") do (
    if exist "%%~D\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" set "NODE=%%~D\resources\runtime\primary-runtime\dependencies\node\bin\node.exe"
  )
)
if not defined NODE (
  echo [错误] 没找到 Node.js。请先安装 Node.js 或 DSH。
  set /p OPEN_DL=打开 Node.js 下载页吗？[Y/N]
  if /i "!OPEN_DL!"=="Y" start https://nodejs.org/zh-cn/download
  pause
  exit /b 1
)

rem 可选参数：autostart-on 开启开机自启 / autostart-off 取消
if /i "%~1"=="autostart-on" (
  > "%~dp0boot-hidden.vbs" echo Set sh = CreateObject("WScript.Shell"^)
  >> "%~dp0boot-hidden.vbs" echo sh.Run "cmd /c ""%~f0""", 0, False
  powershell -NoProfile -Command "Register-ScheduledTask -TaskName 'DshMcpAnywhereBatBoot' -Action (New-ScheduledTaskAction -Execute 'wscript.exe' -Argument '\"%~dp0boot-hidden.vbs\"') -Trigger (New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME) -Force | Out-Null"
  echo 已开启开机自启（隐藏运行）。
  pause
  exit /b 0
)
if /i "%~1"=="autostart-off" (
  powershell -NoProfile -Command "Unregister-ScheduledTask -TaskName 'DshMcpAnywhereBatBoot' -Confirm:$false -ErrorAction SilentlyContinue"
  del /q "%~dp0boot-hidden.vbs" 2>nul
  echo 已取消开机自启。
  pause
  exit /b 0
)

rem 检查更新（失败不阻塞启动）
"%NODE%" -e "const v=require('./package.json').version;fetch('https://api.github.com/repos/a1417091141/dsh-mcp-anywhere/releases/latest',{headers:{'User-Agent':'dsh-mcp-anywhere'}}).then(r=>r.json()).then(j=>{const t=(j.tag_name||'').replace(/^v/,'');if(t&&t!==v)console.log('[UPDATE] v'+t+' available (current v'+v+'): '+j.html_url)}).catch(()=>{})" 2>nul

rem 端口占用检查
netstat -ano | findstr /r /c:":%DSH_MCP_PORT% .*LISTENING" >nul
if not errorlevel 1 (
  echo [错误] 端口 %DSH_MCP_PORT% 已被占用，网关可能已经在运行。
  pause
  exit /b 1
)

echo 正在启动 dsh-mcp-anywhere 网关（独立运行，无需 DSH）...
echo 连接地址（本机）: http://127.0.0.1:%DSH_MCP_PORT%/mcp
for /f "tokens=2 delims=:" %%A in ('ipconfig ^| findstr /c:"IPv4"') do echo 连接地址（局域网）: http://%%A:%DSH_MCP_PORT%/mcp
echo 令牌文件: %USERPROFILE%\.dsh\dsh-mcp-anywhere\token.txt
echo 关闭此窗口即停止网关，崩溃会自动重启。
echo GitHub: https://github.com/a1417091141/dsh-mcp-anywhere（好用请点个星星！）
echo.

:loop
"%NODE%" server.js
echo [警告] 网关已退出，3 秒后自动重启...（Ctrl+C 停止）
timeout /t 3 >nul
goto loop
