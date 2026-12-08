$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$env:PORT = '4173'
$uri = 'http://127.0.0.1:4173'
try {
    $existing = Invoke-RestMethod "$uri/api/health" -TimeoutSec 2
} catch {
    if ($_.Exception.Response) { throw '端口 4173 已由旧版或其他程序占用，请关闭旧后台后再启动。' }
    Start-Process -FilePath (Join-Path $root 'runtime/node.exe') -ArgumentList ('"' + (Join-Path $root 'server.mjs') + '"') -WorkingDirectory $root -WindowStyle Hidden
    for ($attempt = 0; $attempt -lt 30; $attempt++) {
        Start-Sleep -Milliseconds 500
        try { $existing = Invoke-RestMethod "$uri/api/health" -TimeoutSec 2; break } catch {}
    }
}
if ($null -eq $existing -or $existing.app -ne 'textbook-reader' -or !$existing.ready) { throw '教材精读启动失败，请检查端口或运行 server.mjs 查看错误。' }
Start-Process $uri

