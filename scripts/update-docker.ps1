<#
.SYNOPSIS
  Atualiza o servidor Docker do Beat Productor: git pull -> build da imagem -> recria o container.

.DESCRIPTION
  O container antigo só é removido depois que a imagem nova compila; se o build falhar, o servidor
  continua no ar com a versão anterior.
  -Name  nome do container (e da imagem). Padrão: beatproductor
  -Port  porta do computador onde o app fica. Padrão: a mesma do container atual, ou 7860.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\update-docker.ps1
  powershell -ExecutionPolicy Bypass -File scripts\update-docker.ps1 -Name meu-beat -Port 8080
#>
param(
  [string]$Name = "beatproductor",
  [int]$Port = 0
)

$ErrorActionPreference = "Stop"
Set-Location (Split-Path -Parent $PSScriptRoot)

function Invoke-Step([string]$Command, [string[]]$Arguments) {
  & $Command @Arguments
  if ($LASTEXITCODE -ne 0) { throw "Falhou: $Command $($Arguments -join ' ')" }
}

Write-Host "==> Baixando a versão nova (git pull)"
$changes = git status --porcelain --untracked-files=no
if ($changes) {
  Write-Warning "Há arquivos modificados neste computador; o git pull pode recusar:"
  $changes | ForEach-Object { Write-Warning $_ }
}
Invoke-Step git @("pull", "--ff-only")
Write-Host "    versão: $(git log -1 --format='%h %s')"

Write-Host "==> Gerando a imagem $Name"
Invoke-Step docker @("build", "-t", $Name, ".")

# Porta: a escolhida, a do container atual, ou 7860.
if ($Port -eq 0) {
  $mapped = $null
  try { $mapped = docker port $Name 7860/tcp 2>$null | Select-Object -First 1 } catch { }
  if ($mapped -match ':(\d+)$') { $Port = [int]$Matches[1] } else { $Port = 7860 }
}

Write-Host "==> Recriando o container $Name (porta $Port)"
try { docker rm -f $Name 2>$null | Out-Null } catch { } # sem container antigo: nada a remover
Invoke-Step docker @("run", "-d", "--name", $Name, "--restart", "unless-stopped", "-p", "${Port}:7860", $Name)

Write-Host "==> Esperando o app responder"
for ($i = 0; $i -lt 30; $i++) {
  try {
    Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 "http://127.0.0.1:$Port/api/health" | Out-Null
    Write-Host "Pronto: http://127.0.0.1:$Port (no navegador, recarregue a página)"
    exit 0
  } catch {
    Start-Sleep -Seconds 1
  }
}
Write-Warning "O app não respondeu em 30 s. Últimas linhas do log:"
docker logs --tail 30 $Name
exit 1
