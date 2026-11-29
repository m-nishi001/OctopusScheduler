# データ投入の本体。起動スクリプトが <アプリの URL>/tools/ からこのファイルを取得して実行する。
#
# 入力(環境変数): OCTOPUS_APP_URL(末尾の / なし)・OCTOPUS_DEPLOY_DIR(deploy フォルダ)・OCTOPUS_DATA_DIR(その親)
# 引数はそのままアップローダー(upload-data.mjs)の末尾に渡す。パスワードは扱わない(アップローダーが聞く)。
#
# 配布済みの起動スクリプトはこの契約だけに頼るので、環境変数と引数の扱いは変えないこと。
# param() は書かない(利用者の引数を $args のまま受け取る)。

$userArgs = $args
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

function Stop-Octopus([string]$Message) {
    Write-Host $Message -ForegroundColor Red
    exit 1
}

# 取得したスクリプトを実行するので、https か、このパソコン上の http だけ(ホスト名は完全一致。user@host は不可)。
# 使えればオリジン(scheme://ホスト:ポート)、使えなければ $null。
function Get-OctopusAppOrigin([string]$Url) {
    if ($Url -notmatch '^(?<scheme>https?)://(?<authority>[^/\\?#]*)') { return $null }
    $scheme = $Matches['scheme'].ToLowerInvariant()
    $authority = $Matches['authority']
    if ($authority -notmatch '^(\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9._-]+)(:[0-9]{1,5})?$') { return $null }
    if ($scheme -eq 'http' -and $authority -notmatch '^(localhost|127\.0\.0\.1)(:[0-9]{1,5})?$') { return $null }
    return "${scheme}://$authority"
}

foreach ($name in 'OCTOPUS_APP_URL', 'OCTOPUS_DEPLOY_DIR', 'OCTOPUS_DATA_DIR') {
    if (-not [Environment]::GetEnvironmentVariable($name)) {
        Stop-Octopus "環境変数 $name がありません。出力フォルダの deploy の起動スクリプトから実行してください"
    }
}
$origin = Get-OctopusAppOrigin $env:OCTOPUS_APP_URL
if (-not $origin) {
    Stop-Octopus 'アプリの URL が使えません。https:// で始まる URL を指定してください(http:// は http://localhost と http://127.0.0.1 だけ)'
}

$tools = Join-Path $env:OCTOPUS_DEPLOY_DIR '.tools'
try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    if (-not (Test-Path -LiteralPath $tools)) { [void](New-Item -ItemType Directory -Force -Path $tools) }
} catch {
    Stop-Octopus "フォルダを作れません: $tools($($_.Exception.Message))"
}

# 毎回上書きする。リダイレクトは追わない(200 以外は失敗)
foreach ($file in 'ensure-node.ps1', 'node-version.txt', 'upload-data.mjs') {
    try {
        $response = Invoke-WebRequest -Uri "$origin/tools/$file" -OutFile (Join-Path $tools $file) -PassThru -UseBasicParsing -MaximumRedirection 0
        if ([int]$response.StatusCode -ne 200) { throw "HTTP $($response.StatusCode)" }
    } catch {
        Stop-Octopus "アプリから $file を取得できませんでした。アプリの URL とインターネット接続を確認してください($origin)"
    }
}

try {
    . (Join-Path $tools 'ensure-node.ps1')
    $node = Get-OctopusNode -ToolsDir $tools
} catch {
    Stop-Octopus "Node.js を用意できませんでした: $($_.Exception.Message)"
}
$env:PATH = (Split-Path -Parent $node) + [IO.Path]::PathSeparator + $env:PATH

# node の標準エラー出力を例外にしない(終了コードで判断する)
$ErrorActionPreference = 'Continue'
& $node (Join-Path $tools 'upload-data.mjs') --url $origin --dir $env:OCTOPUS_DATA_DIR --config (Join-Path $env:OCTOPUS_DEPLOY_DIR 'config.json') @userArgs
exit $LASTEXITCODE
