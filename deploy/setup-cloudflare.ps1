# Cloudflare の環境構築・アプリのデプロイ・削除(Windows)。ふつうは setup-cloudflare.bat をダブルクリックする。
#
#   --check-only  Node.js とビルド済み一式の確認だけ(Cloudflare に接続しない)
#   --no-pause    最後に Enter キーを待たない
#
# それ以外の引数はそのまま scripts\cf-deploy-wizard.js に渡す(--help で一覧)。

$noPause = $args -contains '--no-pause'
$wizardArgs = @($args | Where-Object { $_ -ne '--no-pause' })
$ErrorActionPreference = 'Stop'
$code = 1
try {
    $root = Split-Path -Parent $PSScriptRoot
    . (Join-Path $PSScriptRoot 'lib\ensure-node.ps1')
    $node = Get-OctopusNode -ToolsDir (Join-Path $root '.tools')
    # npm / npx も同じ Node.js のものを使う
    $env:PATH = (Split-Path -Parent $node) + [IO.Path]::PathSeparator + $env:PATH
    Set-Location -LiteralPath $root
    # node の標準エラー出力を例外にしない(終了コードで判断する)
    $ErrorActionPreference = 'Continue'
    & $node (Join-Path $root 'scripts\cf-deploy-wizard.js') @wizardArgs
    $code = $LASTEXITCODE
} catch {
    Write-Host "エラー: $($_.Exception.Message)" -ForegroundColor Red
}
if (-not $noPause) { [void](Read-Host 'Enter キーを押して閉じてください') }
exit $code
