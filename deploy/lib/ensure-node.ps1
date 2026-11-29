# 使う Node.js を用意する(ドットソースして Get-OctopusNode を呼ぶ)。管理者権限は要らない。
#
#   . .\ensure-node.ps1
#   $node = Get-OctopusNode -ToolsDir <ツールを置くフォルダ>
#
# 戻り値は使う node.exe の絶対パス。失敗は例外。案内は Write-Host に出す。
# 順序: システムの node が必要な版以上ならそれを使う → <フォルダ>\node の取得済みを使う → 公式の配布物を取得して SHA256 を照合する。
# 取得する版は、このファイルと同じフォルダの node-version.txt。
#
# 環境変数(テスト用):
#   OCTOPUS_NODE_DIST_BASE     取得元(既定 https://nodejs.org/dist。https か http://localhost / 127.0.0.1 だけ)
#   OCTOPUS_FORCE_PORTABLE_NODE=1  システムの node を使わない

$OctopusEnsureNodeDir = $PSScriptRoot

# node の版が 22.12.0 以上なら $true
function Test-OctopusNodeVersion([string]$NodePath) {
    try {
        $text = [string](& $NodePath --version)
        return ([version]($text.Trim().TrimStart('v'))) -ge [version]'22.12.0'
    } catch {
        return $false
    }
}

# 取得元は https か、このパソコン上の http だけ(ホスト名は完全一致。user@host は不可)
function Test-OctopusNodeDistBase([string]$Url) {
    if ($Url -notmatch '^(?<scheme>https?)://(?<authority>[^/\\?#]+)') { return $false }
    $scheme = $Matches['scheme']
    $authority = $Matches['authority']
    if ($authority.Contains('@')) { return $false }
    if ($scheme -ieq 'https') { return $true }
    return $authority -match '^(localhost|127\.0\.0\.1)(:\d+)?$'
}

# リダイレクトは追わない(200 以外は失敗)
function Save-OctopusNodeFile([string]$Url, [string]$Path) {
    $response = Invoke-WebRequest -Uri $Url -OutFile $Path -PassThru -UseBasicParsing -MaximumRedirection 0 -ErrorAction Stop
    if ([int]$response.StatusCode -ne 200) { throw "HTTP $($response.StatusCode): $Url" }
}

function Get-OctopusNode {
    param([Parameter(Mandatory = $true)][string]$ToolsDir)

    $ErrorActionPreference = 'Stop'
    $ProgressPreference = 'SilentlyContinue'
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

    if ($env:OCTOPUS_FORCE_PORTABLE_NODE -ne '1') {
        $system = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($system -and (Test-OctopusNodeVersion $system.Source)) { return $system.Source }
    }

    if (-not (Test-Path -LiteralPath $ToolsDir)) { [void](New-Item -ItemType Directory -Force -Path $ToolsDir) }
    $tools = (Resolve-Path -LiteralPath $ToolsDir).ProviderPath
    $target = Join-Path $tools 'node'
    $installed = Join-Path $target 'node.exe'
    if ((Test-Path -LiteralPath $installed) -and (Test-OctopusNodeVersion $installed)) { return $installed }

    $version = (Get-Content -LiteralPath (Join-Path $OctopusEnsureNodeDir 'node-version.txt') -Raw).Trim()
    $machine = $env:PROCESSOR_ARCHITEW6432
    if (-not $machine) { $machine = $env:PROCESSOR_ARCHITECTURE }
    switch ($machine) {
        'AMD64' { $arch = 'x64' }
        'ARM64' { $arch = 'arm64' }
        default { throw "この CPU には対応していません: $machine" }
    }
    $base = $env:OCTOPUS_NODE_DIST_BASE
    if (-not $base) { $base = 'https://nodejs.org/dist' }
    $base = $base.TrimEnd('/')
    if (-not (Test-OctopusNodeDistBase $base)) { throw 'Node.js の取得元には https の URL を指定してください' }

    $name = "node-v$version-win-$arch"
    $archive = "$name.zip"
    # 展開先のパスが長くなりすぎないよう、短い名前にする
    $work = Join-Path $tools ('.dl-' + [Guid]::NewGuid().ToString('N').Substring(0, 8))
    [void](New-Item -ItemType Directory -Path $work)
    try {
        Write-Host "Node.js $version を取得しています(初回だけです。数分かかることがあります)"
        $sums = Join-Path $work 'SHASUMS256.txt'
        $zip = Join-Path $work $archive
        try {
            Save-OctopusNodeFile "$base/v$version/SHASUMS256.txt" $sums
            Save-OctopusNodeFile "$base/v$version/$archive" $zip
        } catch {
            throw "Node.js を取得できませんでした。インターネット接続を確認して、もう一度実行してください($($_.Exception.Message))"
        }
        $expected = $null
        foreach ($line in Get-Content -LiteralPath $sums) {
            $parts = $line.Trim() -split '\s+'
            if ($parts.Count -eq 2 -and $parts[1] -ceq $archive) { $expected = $parts[0] }
        }
        if (-not $expected) { throw "SHASUMS256.txt に $archive の行がありません。取得物は使いません" }
        if ((Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ine $expected) {
            throw '取得した Node.js の SHA256 が一致しません。取得物は使いません。もう一度実行してください'
        }

        # 照合してから一時フォルダに展開し、最後に node へ移す(途中で止まったものを取得済みと扱わない)
        $extract = Join-Path $work 'x'
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        [System.IO.Compression.ZipFile]::ExtractToDirectory($zip, $extract)
        $unpacked = Join-Path $extract $name
        if (-not (Test-Path -LiteralPath (Join-Path $unpacked 'node.exe'))) { throw '展開した Node.js に node.exe がありません' }
        if (Test-Path -LiteralPath $target) { Move-Item -LiteralPath $target -Destination (Join-Path $work 'old') }
        Move-Item -LiteralPath $unpacked -Destination $target
    } finally {
        Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
    }
    if (-not (Test-OctopusNodeVersion $installed)) { throw '取得した Node.js を実行できませんでした' }
    return $installed
}
