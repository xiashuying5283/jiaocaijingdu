$ErrorActionPreference = 'Stop'
$project = (Resolve-Path -LiteralPath (Split-Path -Parent $PSScriptRoot)).Path
$env:DOTNET_CLI_TELEMETRY_OPTOUT = '1'
$version = (Get-Content -LiteralPath (Join-Path $project 'package.json') -Raw | ConvertFrom-Json).version
if ($version -notmatch '^\d+\.\d+\.\d+$') { throw '版本号无效。' }
$outputRoot = [IO.Path]::GetFullPath((Join-Path $project 'output'))
$release = [IO.Path]::GetFullPath((Join-Path $outputRoot ('TextbookReader-' + $version)))
if (-not $release.StartsWith($outputRoot + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) { throw '输出目录无效。' }
if (Test-Path -LiteralPath $release) { throw '该版本输出目录已存在，请确认已有产物后调整版本号再打包。' }
$destination = Join-Path $release 'TextbookReader-portable'
New-Item -ItemType Directory -Force $destination, (Join-Path $destination 'runtime') | Out-Null
& node (Join-Path $PSScriptRoot 'build-desktop-icon.mjs')
if ($LASTEXITCODE -ne 0) { throw '桌面图标生成失败。' }
& dotnet build (Join-Path $project 'desktop/TextbookReader.csproj') -c Release -v minimal
if ($LASTEXITCODE -ne 0) { throw 'EXE 编译失败。' }
$desktopBuild = Join-Path $project 'desktop/bin/Release/net48'
foreach ($desktopFile in @('教材精读.exe','教材精读.exe.config','Microsoft.Web.WebView2.Core.dll','Microsoft.Web.WebView2.WinForms.dll','WebView2Loader.dll')) {
 Copy-Item -LiteralPath (Join-Path $desktopBuild $desktopFile) -Destination $destination -Force
}
$files = @('server.mjs','package.json','package-lock.json')
foreach ($file in $files) { Copy-Item -LiteralPath (Join-Path $project $file) -Destination $destination -Force }
Copy-Item -LiteralPath (Join-Path $project 'src') -Destination $destination -Recurse -Force
Copy-Item -LiteralPath (Join-Path $project 'assets') -Destination $destination -Recurse -Force
Copy-Item -LiteralPath (Join-Path $project 'node_modules') -Destination $destination -Recurse -Force
Copy-Item -LiteralPath (Get-Command node).Source -Destination (Join-Path $destination 'runtime/node.exe') -Force
Copy-Item -LiteralPath (Join-Path $PSScriptRoot '使用说明.txt') -Destination $destination -Force
$sourceFiles = @(Get-ChildItem -LiteralPath (Join-Path $destination 'src'), (Join-Path $destination 'assets') -Recurse -File | ForEach-Object { $_.FullName.Substring($destination.Length + 1).Replace('\','/') })
$manifest = @(($files + $sourceFiles + @('教材精读.exe','教材精读.exe.config','Microsoft.Web.WebView2.Core.dll','Microsoft.Web.WebView2.WinForms.dll','WebView2Loader.dll','runtime/node.exe','使用说明.txt')) | Sort-Object -Unique | ForEach-Object { @{ name = $_; sha256 = (Get-FileHash -LiteralPath (Join-Path $destination $_) -Algorithm SHA256).Hash.ToLowerInvariant() } })
@{version=$version;builtAt=[DateTime]::UtcNow.ToString('o');files=$manifest} | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $destination 'build-info.json') -Encoding utf8
$archive = Join-Path $outputRoot ('TextbookReader-' + $version + '.zip')
if (Test-Path -LiteralPath $archive) { throw '同版本压缩包已存在，未覆盖。' }
Compress-Archive -LiteralPath $destination -DestinationPath $archive
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [IO.Compression.ZipFile]::OpenRead($archive)
try {
 foreach ($required in @('教材精读.exe','WebView2Loader.dll','Microsoft.Web.WebView2.Core.dll','Microsoft.Web.WebView2.WinForms.dll','server.mjs','src/server/server.mjs','src/server/desktop-control.mjs','src/server/library-store.mjs','src/server/storage-location.mjs','src/server/folder-picker.mjs','src/server/local-security.mjs','src/shared/assessment.js','src/shared/rules/textbook-rules.js','src/client/index.html','src/client/graph-assessments.js','build-info.json')) {
  if (-not ($zip.Entries | Where-Object { $_.FullName.Replace('\','/').EndsWith('/' + $required) })) { throw ('压缩包缺少 ' + $required) }
 }
 if ($zip.Entries | Where-Object { $_.FullName -match '(^|[\\/])\.env($|\.)|paddle-ocr|\.ocr-venv|\.math-venv' }) { throw '压缩包含有不应分发的文件。' }
} finally { $zip.Dispose() }
Write-Output $archive





