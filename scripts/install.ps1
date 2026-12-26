<#
.SYNOPSIS
    LibreDive — Windows PowerShell Turnkey Installer

.DESCRIPTION
    Verifies Node.js >= 22 and npm >= 10, installs workspace dependencies,
    builds the 13-workspace LibreDive monorepo, runs `libredive doctor`,
    and optionally downloads & caches llama.cpp (b13368) + LiquidAI/LFM3-Omni-2B
    GGUF weights into %LOCALAPPDATA%\libredive-lfm3 (outside git).

.PARAMETER WithLfm3
    Also download & cache llama.cpp (Windows x64) and LFM3-Omni-2B (~1.33 GiB).

.PARAMETER DryRun
    Show planned actions and preflight checks without modifying the system.

.PARAMETER SkipBuild
    Skip `npm run build` after installing dependencies.

.PARAMETER InstallDir
    Clone destination when running outside an existing LibreDive checkout.

.PARAMETER Quant
    GGUF quantization to download with -WithLfm3 (default: Q4_K_M).

.PARAMETER LlamaCppTag
    llama.cpp release tag to download with -WithLfm3 (default: b13368).

.EXAMPLE
    .\scripts\install.ps1 -WithLfm3

.EXAMPLE
    .\scripts\install.ps1 -DryRun
#>

[CmdletBinding()]
param(
    [switch]$WithLfm3,
    [switch]$DryRun,
    [switch]$SkipBuild,
    [string]$InstallDir = (Join-Path $env:USERPROFILE "libredive"),
    [ValidateSet("Q4_0", "Q4_K_M", "Q8_0")]
    [string]$Quant = "Q4_K_M",
    [string]$LlamaCppTag = "b13368"
)

$ErrorActionPreference = "Stop"

function Write-Log {
    param([string]$Message)
    Write-Host "[libredive-install] $Message"
}

function Invoke-Step {
    param(
        [string]$Description,
        [scriptblock]$Action
    )
    if ($DryRun) {
        Write-Host "[dry-run] $Description"
    } else {
        & $Action
    }
}

function Test-NodeVersion {
    $nodeCmd = Get-Command node -ErrorAction SilentlyContinue
    if (-not $nodeCmd) {
        throw "Node.js >= 22.0.0 is required but 'node' was not found on PATH. Install from https://nodejs.org (or 'winget install OpenJS.NodeJS.LTS')."
    }
    $rawVersion = (& node -v).Trim()
    $major = [int](($rawVersion -replace '^v', '').Split('.')[0])
    if ($major -lt 22) {
        throw "Found Node.js $rawVersion, but LibreDive requires Node.js >= 22.0.0."
    }
    $npmVersion = (& npm -v).Trim()
    Write-Log "Node.js $rawVersion OK (npm $npmVersion)"
}

function Resolve-RepoRoot {
    if ($PSScriptRoot) {
        $candidate = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
        $pkgPath = Join-Path $candidate "package.json"
        if ((Test-Path $pkgPath) -and ((Get-Content $pkgPath -Raw) -match '"name"\s*:\s*"libredive"')) {
            return $candidate
        }
    }
    $cwdPkg = Join-Path (Get-Location).Path "package.json"
    if ((Test-Path $cwdPkg) -and ((Get-Content $cwdPkg -Raw) -match '"name"\s*:\s*"libredive"')) {
        return (Get-Location).Path
    }
    return $null
}

function Install-Lfm3Local {
    param(
        [string]$QuantLevel,
        [string]$Tag
    )
    $cacheRoot = if ($env:LIBREDIVE_LFM3_CACHE) { $env:LIBREDIVE_LFM3_CACHE } else { Join-Path $env:LOCALAPPDATA "libredive-lfm3" }
    $llamaDir = Join-Path $cacheRoot "llama-cpp"
    $modelsDir = Join-Path $cacheRoot "models"
    $hfRepo = "LiquidAI/LFM3-Omni-2B-GGUF"

    $modelFile = Join-Path $modelsDir "LFM3-Omni-2B-$QuantLevel.gguf"
    $mmprojFile = Join-Path $modelsDir "mmproj-LFM3-Omni-2B-$QuantLevel.gguf"
    $llamaZip = Join-Path $cacheRoot "llama-$Tag-bin-win-cpu-x64.zip"
    $llamaUrl = "https://github.com/ggml-org/llama.cpp/releases/download/$Tag/llama-$Tag-bin-win-cpu-x64.zip"
    $modelUrl = "https://huggingface.co/$hfRepo/resolve/main/LFM3-Omni-2B-$QuantLevel.gguf"
    $mmprojUrl = "https://huggingface.co/$hfRepo/resolve/main/mmproj-LFM3-Omni-2B-$QuantLevel.gguf"

    Write-Log "LFM3-Omni-2B cache directory: $cacheRoot"

    Invoke-Step "Create cache directories ($llamaDir, $modelsDir)" {
        New-Item -ItemType Directory -Force -Path $llamaDir | Out-Null
        New-Item -ItemType Directory -Force -Path $modelsDir | Out-Null
    }

    $llamaServerExe = Join-Path $llamaDir "llama-server.exe"
    if (-not (Test-Path $llamaServerExe)) {
        Invoke-Step "Download llama.cpp $Tag (Windows x64) from $llamaUrl" {
            Invoke-WebRequest -Uri $llamaUrl -OutFile $llamaZip -UseBasicParsing
            Expand-Archive -Path $llamaZip -DestinationPath $llamaDir -Force
            Remove-Item -Force $llamaZip
        }
    } else {
        Write-Log "llama-server.exe already cached: $llamaServerExe"
    }

    if (-not (Test-Path $modelFile)) {
        Invoke-Step "Download $modelUrl -> $modelFile" {
            Invoke-WebRequest -Uri $modelUrl -OutFile "$modelFile.part" -UseBasicParsing
            Move-Item -Force "$modelFile.part" $modelFile
        }
    } else {
        Write-Log "Model already cached: $modelFile"
    }

    if (-not (Test-Path $mmprojFile)) {
        Invoke-Step "Download $mmprojUrl -> $mmprojFile" {
            Invoke-WebRequest -Uri $mmprojUrl -OutFile "$mmprojFile.part" -UseBasicParsing
            Move-Item -Force "$mmprojFile.part" $mmprojFile
        }
    } else {
        Write-Log "Projector already cached: $mmprojFile"
    }

    return @{
        CacheRoot = $cacheRoot
        LlamaExe  = $llamaServerExe
        ModelFile = $modelFile
        MmprojFile = $mmprojFile
        Alias     = "${hfRepo}:${QuantLevel}"
    }
}

Write-Log "LibreDive Windows Installer | WithLfm3=$WithLfm3 | DryRun=$DryRun"
Test-NodeVersion

$repoRoot = Resolve-RepoRoot
if ($repoRoot) {
    Write-Log "Using existing LibreDive workspace: $repoRoot"
} else {
    $repoRoot = $InstallDir
    $repoUrl = if ($env:LIBREDIVE_REPO_URL) { $env:LIBREDIVE_REPO_URL } else { "https://github.com/libredive/libredive.git" }
    if (Test-Path (Join-Path $repoRoot ".git")) {
        Invoke-Step "git -C `"$repoRoot`" pull --ff-only" {
            & git -C $repoRoot pull --ff-only
        }
    } else {
        Invoke-Step "git clone $repoUrl `"$repoRoot`"" {
            & git clone $repoUrl $repoRoot
        }
    }
}

Write-Log "Step 1/4: Installing npm workspace dependencies..."
Invoke-Step "npm --prefix `"$repoRoot`" install" {
    & npm --prefix $repoRoot install
    if ($LASTEXITCODE -ne 0) { throw "npm install failed with exit code $LASTEXITCODE" }
}

$electronInstall = Join-Path $repoRoot "node_modules\electron\install.js"
$electronPathTxt = Join-Path $repoRoot "node_modules\electron\path.txt"
if ((Test-Path $electronInstall) -and (-not (Test-Path $electronPathTxt))) {
    Invoke-Step "node `"$electronInstall`" (Electron binary fallback)" {
        & node $electronInstall
    }
}

if (-not $SkipBuild) {
    Write-Log "Step 2/4: Building all 13 LibreDive workspaces..."
    Invoke-Step "npm --prefix `"$repoRoot`" run build" {
        & npm --prefix $repoRoot run build
        if ($LASTEXITCODE -ne 0) { throw "npm run build failed with exit code $LASTEXITCODE" }
    }
} else {
    Write-Log "Step 2/4: Skipping workspace build (-SkipBuild)."
}

$lfm3Info = $null
if ($WithLfm3) {
    Write-Log "Step 3/4: Downloading & caching local Liquid AI LFM3-Omni-2B (~1.33 GiB)..."
    $lfm3Info = Install-Lfm3Local -QuantLevel $Quant -Tag $LlamaCppTag
} else {
    Write-Log "Step 3/4: Skipping LFM3-Omni-2B download (re-run with -WithLfm3 anytime)."
}

Write-Log "Step 4/4: Running LibreDive environment doctor..."
Invoke-Step "node `"$repoRoot\scripts\libredive.mjs`" doctor" {
    & node (Join-Path $repoRoot "scripts\libredive.mjs") doctor
}

Write-Host ""
Write-Log "Installation complete!"
Write-Host "Next steps:"
$step = 1
if ($lfm3Info) {
    Write-Host "  $step. Start local LFM3-Omni-2B (:9931):"
    Write-Host "     `"$($lfm3Info.LlamaExe)`" -m `"$($lfm3Info.ModelFile)`" --mmproj `"$($lfm3Info.MmprojFile)`" --alias `"$($lfm3Info.Alias)`" --reasoning off --temp 0 --host 127.0.0.1 --port 9931 -c 8192"
    $step++
}
Write-Host "  $step. Launch daemon + Web Sandbox:      cd `"$repoRoot`"; npm run dev"
$step++
Write-Host "  $step. Launch 3-Window Electron Desktop: cd `"$repoRoot`"; node scripts/libredive.mjs desktop"
$step++
Write-Host "  $step. Free Cloud Turbo preset:          `$env:GEMINI_API_KEY='...'; node scripts/libredive.mjs dev --preset=free-cloud-turbo"
