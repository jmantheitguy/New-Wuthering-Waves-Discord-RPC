[CmdletBinding()]
param(
    [Parameter(Mandatory)] [ValidatePattern('^(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})$')] [string] $Version,
    [Parameter(Mandatory)] [string] $MakeNsis,
    [Parameter(Mandatory)] [string] $NodeDistribution,
    [string] $OutputDirectory = (Join-Path $PSScriptRoot 'dist'),
    [string] $Repository = 'jmantheitguy/New-Wuthering-Waves-Discord-RPC'
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'UpdateSigning.ps1')
if ($Repository -notmatch '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$') { throw 'Repository must be owner/name.' }
$makeNsisPath = (Resolve-Path -LiteralPath $MakeNsis).Path
$nodePath = (Resolve-Path -LiteralPath $NodeDistribution).Path
$nodeSignature = Get-AuthenticodeSignature -LiteralPath (Join-Path $nodePath 'node.exe')
if ($nodeSignature.Status -ne 'Valid' -or $nodeSignature.SignerCertificate.Subject -notmatch 'CN=OpenJS Foundation(?:,|$)') {
    throw 'Use an official Windows Node.js x64 distribution with a valid OpenJS signature.'
}
if (!(Test-Path -LiteralPath (Join-Path $nodePath 'LICENSE') -PathType Leaf)) { throw 'Node.js LICENSE is missing.' }
$nodePlatform = & (Join-Path $nodePath 'node.exe') -p "process.arch + ' ' + process.versions.node"
if ($LASTEXITCODE -ne 0 -or $nodePlatform -notmatch '^x64 (\d+)\.' -or [int]$Matches[1] -lt 24) {
    throw 'Use Node.js 24 or later for Windows x64.'
}
$null = New-Item -ItemType Directory -Path $OutputDirectory -Force
$outputPath = (Resolve-Path -LiteralPath $OutputDirectory).Path
$installer = Join-Path $outputPath "WuWaPresence-Setup-$Version-x64.exe"
$build = Join-Path $outputPath '.installer-build'
$null = New-Item -ItemType Directory -Path $build -Force
$key = Open-WuWaPublisherKey
$rsa = [Security.Cryptography.RSACng]::new($key)
try {
    $release = [ordered] @{
        version = $Version
        feed = "https://github.com/$Repository/releases/latest/download/wuwa-update.json"
        publicKey = [Convert]::ToBase64String($rsa.ExportSubjectPublicKeyInfo())
    }
    [IO.File]::WriteAllText((Join-Path $build 'release.json'), (ConvertTo-Json -InputObject $release -Compress))
} finally {
    $rsa.Dispose()
    $key.Dispose()
}
$compiler = Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
& $compiler /nologo /target:winexe /platform:x64 /define:INSTALLED /optimize+ /codepage:65001 /reference:System.Windows.Forms.dll /reference:System.Drawing.dll /reference:System.Web.Extensions.dll "/win32icon:$PSScriptRoot\installed.ico" "/out:$build\WuWaPresence.exe" "$PSScriptRoot\Tray.cs"
if ($LASTEXITCODE -ne 0) { throw 'The tray application failed to compile.' }
& $makeNsisPath /V2 "/DAPP_VERSION=$Version" "/DPROJECT=$PSScriptRoot" "/DAPP_BUILD=$build" "/DNODE_DIST=$nodePath" "/DINSTALLER_OUT=$installer" "$PSScriptRoot\installer.nsi"
if ($LASTEXITCODE -ne 0) { throw 'The installer failed to compile.' }
& (Join-Path $PSScriptRoot 'New-UpdateManifest.ps1') -Installer $installer -Version $Version -Repository $Repository
Get-Item -LiteralPath $installer
