param(
    [string[]]$Targets = @(
        "C:\Users\Administrator\.dsh\skills\game-asset-forge",
        "E:\godot\.dsh\skills\game-asset-forge",
        "E:\godot\project\cat\.dsh\skills\game-asset-forge",
        "E:\godot\godot-ai-starter\.dsh\skills\game-asset-forge"
    )
)

$ErrorActionPreference = "Stop"
$Source = Join-Path $PSScriptRoot "..\skills\game-asset-forge"
$Source = (Resolve-Path $Source).Path
if (-not (Test-Path (Join-Path $Source "SKILL.md"))) {
    throw "source skill not found: $Source"
}

foreach ($target in $Targets) {
    New-Item -ItemType Directory -Force -Path $target | Out-Null
    Copy-Item -Recurse -Force (Join-Path $Source "*") $target
    Write-Host "[skill] $Source -> $target"
}

Write-Host "[skill] done. Refresh Settings -> Skills and Commands in DSH."
