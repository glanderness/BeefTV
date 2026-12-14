#Requires -Version 5.1
[CmdletBinding()]
param(
    [ValidateSet("directml")][string]$Variant = "directml",
    [Parameter(Mandatory = $true)][string]$FFmpegDir,
    [string]$OutputDir = (Join-Path $PSScriptRoot "..\build\depth-runtime")
)

$ErrorActionPreference = "Stop"
if ($env:OS -ne "Windows_NT" -or -not [Environment]::Is64BitProcess) {
    throw "Windows 深度运行包必须在 64 位 Windows 上构建"
}
if (-not (Get-Command "uv" -ErrorAction SilentlyContinue)) {
    throw "构建缺少 uv"
}
$ffmpegSource = (Resolve-Path -LiteralPath $FFmpegDir).Path
$media = & (Join-Path $PSScriptRoot "assert-media-runtime-windows.ps1") -Runtime $ffmpegSource

$repoRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot "..")).Path
$scratch = Join-Path ([System.IO.Path]::GetTempPath()) ("beeftv-depth-build-" + [guid]::NewGuid().ToString("N"))
$runtime = Join-Path $scratch "runtime"
$destination = (New-Item -ItemType Directory -Path $OutputDir -Force).FullName
New-Item -ItemType Directory -Path $runtime -Force | Out-Null
try {
    & uv python install 3.11
    if ($LASTEXITCODE -ne 0) { throw "安装固定 Python 3.11 失败" }
    $managedPython = (& uv python find 3.11 --managed-python).Trim()
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $managedPython)) { throw "找不到 uv 管理的 Windows Python 3.11" }
    $pythonRoot = Split-Path -Parent $managedPython
    $pythonStage = Join-Path $runtime ".python"
    Copy-Item -LiteralPath $pythonRoot -Destination $pythonStage -Recurse -Force
    $python = Join-Path $pythonStage "python.exe"
    $sitePackages = Join-Path $pythonStage "Lib\site-packages"
    $packages = @(
        "onnxruntime-directml==1.24.4",
        "numpy==2.1.3",
        "opencv-python-headless==4.10.0.84"
    )
    & uv pip install --python $python --target $sitePackages @packages
    if ($LASTEXITCODE -ne 0) { throw "$Variant 依赖安装失败" }

    # Prune stdlib test/GUI trees and bytecode caches not needed at runtime.
    foreach ($pruneRel in @("Lib\test", "Lib\tkinter", "Lib\idlelib", "Lib\ensurepip", "tcl")) {
        $prunePath = Join-Path $pythonStage $pruneRel
        if (Test-Path -LiteralPath $prunePath) {
            Remove-Item -LiteralPath $prunePath -Recurse -Force
        }
    }
    Get-ChildItem -LiteralPath $pythonStage -Recurse -Directory -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -eq "__pycache__" } |
        Remove-Item -Recurse -Force
    Get-ChildItem -LiteralPath $pythonStage -Recurse -File -ErrorAction SilentlyContinue |
        Where-Object { $_.Extension -eq ".pyc" -or $_.Extension -eq ".pyo" } |
        Remove-Item -Force

    $workerDir = Join-Path $runtime "worker"
    New-Item -ItemType Directory -Path $workerDir -Force | Out-Null
    Copy-Item -LiteralPath (Join-Path $repoRoot "tools\depth-capture\depth_capture") -Destination $workerDir -Recurse
    Get-ChildItem -LiteralPath $workerDir -Recurse -Directory -Filter "__pycache__" -ErrorAction SilentlyContinue | Remove-Item -Recurse -Force

    $bin = Join-Path $runtime "bin"
    New-Item -ItemType Directory -Path $bin -Force | Out-Null
    foreach ($file in @("ffmpeg.exe", "ffprobe.exe", "LICENSE.txt", "LICENSE", "README.txt", "manifest.json")) {
        Copy-Item -LiteralPath (Join-Path $ffmpegSource $file) -Destination $bin
    }

    # A copied interpreter must still import its packages after relocation.
    $relocated = Join-Path $scratch "中文 path\runtime"
    New-Item -ItemType Directory -Path (Split-Path -Parent $relocated) -Force | Out-Null
    Move-Item -LiteralPath $runtime -Destination $relocated
    & (Join-Path $PSScriptRoot "test-depth-runtime-windows.ps1") -Variant $Variant -RuntimeRoot $relocated
    if ($LASTEXITCODE -ne 0) { throw "运行包搬移自检失败" }

    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $name = "beeftv-depth-runtime-v3-windows-amd64-$Variant.zip"
    $archivePath = Join-Path $destination $name
    if (Test-Path -LiteralPath $archivePath) { throw "目标运行包已存在，拒绝覆盖: $archivePath" }
    [System.IO.Compression.ZipFile]::CreateFromDirectory($relocated, $archivePath)
    # Verify the final ZIP, including its receipt, before computing or publishing metadata.
    $media = & (Join-Path $PSScriptRoot "assert-media-runtime-windows.ps1") -DepthArchive $archivePath
    $archiveSize = (Get-Item -LiteralPath $archivePath).Length
    if ($archiveSize -ge 2GB) {
        throw "Windows ONNX 运行包体积异常超过 2 GiB ($archiveSize bytes)"
    }
    $archive = [System.IO.Compression.ZipFile]::OpenRead($archivePath)
    try {
        $count = $archive.Entries.Count
        $expandedSize = [long]0
        foreach ($item in $archive.Entries) { $expandedSize += $item.Length }
    } finally { $archive.Dispose() }
    $artifact = [ordered]@{
        name = $name
        size = $archiveSize
        sha256 = (Get-FileHash -LiteralPath $archivePath -Algorithm SHA256).Hash.ToLowerInvariant()
        files = $count
        expandedSize = $expandedSize
        mediaRuntime = $media
    }
    $artifact | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $destination "$name.json") -Encoding UTF8
    Write-Output $artifact
} finally {
    if (Test-Path -LiteralPath $scratch) { Remove-Item -LiteralPath $scratch -Recurse -Force }
}
