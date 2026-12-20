# Start dsh-mcp-anywhere in the background and open the firewall port.
# Run this script from an elevated PowerShell window.
$ErrorActionPreference = 'Stop'
$port = if ($env:DSH_MCP_PORT) { $env:DSH_MCP_PORT } else { 8787 }
$dir = Split-Path -Parent $MyInvocation.MyCommand.Path
# This script opens the firewall for direct LAN / public-IP access, so it binds
# all addresses unless DSH_MCP_HOST says otherwise (the gateway default is 127.0.0.1).
if (-not $env:DSH_MCP_HOST) { $env:DSH_MCP_HOST = '0.0.0.0' }

$ruleName = "dsh-mcp-anywhere $port"
if (-not (Get-NetFirewallRule -DisplayName $ruleName -ErrorAction SilentlyContinue)) {
  New-NetFirewallRule -DisplayName $ruleName -Direction Inbound -Action Allow -Protocol TCP -LocalPort $port | Out-Null
  Write-Host "firewall rule added for TCP $port"
} else {
  Write-Host "firewall rule already present for TCP $port"
}

$existing = Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" |
  Where-Object { $_.CommandLine -like '*dshmcp*server.js*' }
if ($existing) { Write-Host "already running (pid $($existing.ProcessId))"; return }

# Prefer Node.js on PATH. Falling back to the DeepSeek Harness exe works, but it
# keeps DSH's install folder locked, so DSH cannot install its own updates.
$exe = (Get-Command node -ErrorAction SilentlyContinue | Select-Object -First 1).Source
if (-not $exe) {
  $exe = @("D:\DeepSeek Harness", "$env:ProgramFiles\DeepSeek Harness", "$env:LOCALAPPDATA\Programs\DeepSeek Harness") |
    ForEach-Object { Join-Path $_ 'DeepSeek Harness.exe' } | Where-Object { Test-Path $_ } | Select-Object -First 1
  if (-not $exe) { throw 'Node.js not found: install Node.js (or DeepSeek Harness as a fallback runtime)' }
  $env:ELECTRON_RUN_AS_NODE = '1'
  Write-Host "Node.js not on PATH; using $exe (DSH cannot self-update while the gateway runs on it)"
}
Start-Process -FilePath $exe -ArgumentList "server.js" -WorkingDirectory $dir -WindowStyle Hidden
Write-Host "started; token in $env:USERPROFILE\.dsh\dsh-mcp-anywhere\token.txt"
Write-Host "health: http://127.0.0.1:$port/health"
