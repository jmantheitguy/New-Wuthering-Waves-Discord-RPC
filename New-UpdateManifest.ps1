[CmdletBinding()]
param(
    [Parameter(Mandatory)] [string] $Installer,
    [Parameter(Mandatory)] [ValidatePattern('^(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})$')] [string] $Version,
    [string] $Repository = 'jmantheitguy/New-Wuthering-Waves-Discord-RPC',
    [string] $RecoveryKeyFile,
    [SecureString] $RecoveryPassphrase
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'UpdateSigning.ps1')
if ($Repository -notmatch '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$') { throw 'Repository must be owner/name.' }
$file = Get-Item -LiteralPath $Installer
$expectedName = "WuWaPresence-Setup-$Version-x64.exe"
if ($file.Name -ne $expectedName -or $file.VersionInfo.ProductVersion -ne $Version) {
    throw 'The installer filename and product version must match the release version.'
}
$rsa = Open-WuWaReleaseSigner $RecoveryKeyFile $RecoveryPassphrase
try {
    $entry = [ordered] @{
        app = 'WuWaPresence'
        platform = 'win32-x64'
        version = $Version
        size = $file.Length
        sha256 = (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
        url = "https://github.com/$Repository/releases/download/v$Version/$expectedName"
    }
    $bytes = [Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -InputObject $entry -Compress))
    $signature = $rsa.SignData($bytes, [Security.Cryptography.HashAlgorithmName]::SHA256,
        [Security.Cryptography.RSASignaturePadding]::Pkcs1)
    $manifest = [ordered] @{
        schema = 1
        payload = [Convert]::ToBase64String($bytes)
        signature = [Convert]::ToBase64String($signature)
    }
    $manifestPath = Join-Path $file.DirectoryName 'wuwa-update.json'
    [IO.File]::WriteAllText($manifestPath, (ConvertTo-Json -InputObject $manifest -Compress))
    Get-Item -LiteralPath $manifestPath
} finally {
    $rsa.Dispose()
}
