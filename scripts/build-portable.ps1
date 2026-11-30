# 组装 Windows 便携包：runtime + ollama + web + 启动脚本 -> dist\QScode-win64.zip
param([switch]$SkipDownload)

$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot

if (-not $SkipDownload) { & (Join-Path $PSScriptRoot 'bootstrap.ps1') }

$Dist = Join-Path $Root 'dist\QScode-win64'
$Zip = Join-Path $Root 'dist\QScode-win64.zip'
if (Test-Path $Dist) { Remove-Item $Dist -Recurse -Force }
New-Item -ItemType Directory -Force $Dist | Out-Null

$Items = @('web', 'scripts', 'runtime', 'ollama', 'docs', '启动.bat', '启动.vbs', 'qscode.ico', 'README.md')
foreach ($item in $Items) {
    $src = Join-Path $Root $item
    if (Test-Path $src) {
        Copy-Item $src -Destination (Join-Path $Dist $item) -Recurse -Force
    } else {
        Write-Warning "缺少 $item，已跳过"
    }
}

if (Test-Path $Zip) { Remove-Item $Zip -Force }
Add-Type -AssemblyName System.IO.Compression.FileSystem
[System.IO.Compression.ZipFile]::CreateFromDirectory(
    $Dist, $Zip, [System.IO.Compression.CompressionLevel]::Fastest, $false)
Write-Host "[完成] $Zip"
