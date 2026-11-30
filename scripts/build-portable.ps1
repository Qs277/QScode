# 组装 Windows 便携包：runtime + ollama + web + 启动脚本 -> dist\QScode-win64.zip
param([switch]$SkipDownload)

$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot

if (-not $SkipDownload) { & (Join-Path $PSScriptRoot 'bootstrap.ps1') }

$Dist = Join-Path $Root 'dist\QScode-win64'
$Zip = Join-Path $Root 'dist\QScode-win64.zip'
if (Test-Path $Dist) { Remove-Item $Dist -Recurse -Force }
New-Item -ItemType Directory -Force $Dist | Out-Null

$Items = @('web', 'scripts', 'runtime', 'ollama', 'docs')
foreach ($item in $Items) {
    $src = Join-Path $Root $item
    if (Test-Path $src) {
        Copy-Item $src -Destination (Join-Path $Dist $item) -Recurse -Force
    } else {
        Write-Warning "缺少 $item，已跳过"
    }
}
foreach ($pattern in @('*.bat', '*.vbs', '*.ico', 'README.md')) {
    Get-ChildItem -Path $Root -Filter $pattern -File | Copy-Item -Destination $Dist -Force
}
if (-not (Get-ChildItem $Dist -Filter '*.bat')) { throw 'launcher missing' }

# 精简非 NVIDIA 运行库，减小发布包体积（AMD / ROCm 用户可自行从 ollama 官方包补全）
foreach ($lib in @('rocm_v7_1', 'cuda_v13')) {
    $p = Join-Path $Dist "ollama\lib\ollama\$lib"
    if (Test-Path $p) { Remove-Item $p -Recurse -Force }
}

if (Test-Path $Zip) { Remove-Item $Zip -Force }
Add-Type -AssemblyName System.IO.Compression.FileSystem
[System.IO.Compression.ZipFile]::CreateFromDirectory(
    $Dist, $Zip, [System.IO.Compression.CompressionLevel]::Fastest, $false)
Write-Host "[完成] $Zip"
