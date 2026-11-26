[CmdletBinding()]
param(
    [Parameter(Mandatory)] [string] $BackupPath,
    [string] $PublicKeyPath = (Join-Path $PSScriptRoot 'recovery-public-key.txt'),
    [SecureString] $Passphrase
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'UpdateSigning.ps1')
Initialize-WuWaEncryptedKeys
if (![IO.Path]::IsPathFullyQualified($BackupPath)) { throw 'Use an absolute path on your backup drive.' }
if (!(Test-Path -LiteralPath (Split-Path -Parent $BackupPath) -PathType Container)) { throw 'The backup drive or folder is unavailable.' }
if ((Test-Path -LiteralPath $BackupPath) -or (Test-Path -LiteralPath $PublicKeyPath)) {
    throw 'A recovery key or public-key file already exists at one of these paths.'
}

$entered = $null
if (!$Passphrase) {
    Write-Host 'Choose a long passphrase for the encrypted backup. Keep it separately from the backup file.'
    while (!$entered) {
        $first = Read-Host 'New recovery passphrase' -AsSecureString
        $second = Read-Host 'Confirm recovery passphrase' -AsSecureString
        if ($first.Length -ge 14 -and [WuWaEncryptedKeys]::AreEqual($first, $second)) {
            $entered = $first
        } else {
            $first.Dispose()
            Write-Host 'Use at least 14 characters and enter the same passphrase twice.'
        }
        $second.Dispose()
    }
}
$password = $Passphrase ?? $entered
if ($password.Length -lt 14) { throw 'Use a recovery passphrase with at least 14 characters.' }
$rsa = [Security.Cryptography.RSA]::Create(3072)
try {
    $encrypted = [WuWaEncryptedKeys]::Export($rsa, $password)
    $roundTrip = [Security.Cryptography.RSA]::Create()
    try {
        [WuWaEncryptedKeys]::Import($roundTrip, $encrypted, $password)
        $public = [Convert]::ToBase64String($rsa.ExportSubjectPublicKeyInfo())
        if ([Convert]::ToBase64String($roundTrip.ExportSubjectPublicKeyInfo()) -cne $public) {
            throw 'The encrypted recovery key could not be verified.'
        }
    } finally { $roundTrip.Dispose() }
    $stream = [IO.File]::Open($BackupPath, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
    try { $stream.Write($encrypted, 0, $encrypted.Length); $stream.Flush($true) }
    finally { $stream.Dispose() }
    Write-Host "Encrypted recovery key saved to $BackupPath"
    $publicBytes = [Text.Encoding]::ASCII.GetBytes($public + [Environment]::NewLine)
    $stream = [IO.File]::Open($PublicKeyPath, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
    try { $stream.Write($publicBytes, 0, $publicBytes.Length) }
    finally { $stream.Dispose() }
    Write-Host "Public key ready for enrollment."
} finally {
    $rsa.Dispose()
    if ($entered) { $entered.Dispose() }
}
