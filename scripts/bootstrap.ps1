# 首次运行 / CI 用：把 Node 运行时和 Ollama 下载到本仓库目录，解压后即可离线使用。
$ErrorActionPreference = 'Stop'

$Root = Split-Path -Parent $PSScriptRoot
$NodeVersion = 'v22.14.0'
$NodeUrl = "https://nodejs.org/dist/$NodeVersion/node-$NodeVersion-win-x64.zip"
$OllamaUrl = 'https://github.com/ollama/ollama/releases/latest/download/ollama-windows-amd64.zip'

function Get-File([string]$Url, [string]$Out) {
    Write-Host "[下载] $Url"
    & curl.exe -L --fail --retry 3 --retry-delay 2 -o $Out $Url
    if ($LASTEXITCODE -ne 0) { throw "下载失败：$Url" }
}

# ---- Node 运行时 ----
$NodeExe = Join-Path $Root 'runtime\node.exe'
if (-not (Test-Path $NodeExe)) {
    $tmp = Join-Path $env:TEMP "qscode-node-$NodeVersion.zip"
    $dir = Join-Path $env:TEMP "qscode-node-$NodeVersion"
    Get-File $NodeUrl $tmp
    if (Test-Path $dir) { Remove-Item $dir -Recurse -Force }
    Expand-Archive -Path $tmp -DestinationPath $dir -Force
    New-Item -ItemType Directory -Force (Join-Path $Root 'runtime') | Out-Null
    Copy-Item (Join-Path $dir "node-$NodeVersion-win-x64\node.exe") $NodeExe -Force
    Remove-Item $tmp -Force -ErrorAction SilentlyContinue
    Remove-Item $dir -Recurse -Force -ErrorAction SilentlyContinue
    Write-Host "[完成] runtime\node.exe"
} else {
    Write-Host "[跳过] runtime\node.exe 已存在"
}

# ---- Ollama ----
$OllamaExe = Join-Path $Root 'ollama\ollama.exe'
if (-not (Test-Path $OllamaExe)) {
    $tmp = Join-Path $env:TEMP 'qscode-ollama.zip'
    Get-File $OllamaUrl $tmp
    New-Item -ItemType Directory -Force (Join-Path $Root 'ollama') | Out-Null
    Expand-Archive -Path $tmp -DestinationPath (Join-Path $Root 'ollama') -Force
    Remove-Item $tmp -Force -ErrorAction SilentlyContinue
    Write-Host "[完成] ollama\ollama.exe"
} else {
    Write-Host "[跳过] ollama\ollama.exe 已存在"
}

Write-Host '[就绪] 双击 启动.bat 即可运行。'
