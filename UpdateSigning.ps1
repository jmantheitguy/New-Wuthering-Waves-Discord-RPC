function Open-WuWaPublisherKey {
    $keyName = 'WuWaPresence.ReleasePublisher.v1'
    $provider = [Security.Cryptography.CngProvider]::MicrosoftSoftwareKeyStorageProvider
    if ([Security.Cryptography.CngKey]::Exists($keyName, $provider)) {
        return [Security.Cryptography.CngKey]::Open($keyName, $provider)
    }
    throw 'The existing publisher key is unavailable. Use the encrypted recovery backup to sign this release.'
}

function Initialize-WuWaEncryptedKeys {
    if ('WuWaEncryptedKeys' -as [type]) { return }
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Security;
using System.Security.Cryptography;

public static class WuWaEncryptedKeys
{
    private static char[] CopyPassword(SecureString password)
    {
        IntPtr memory = Marshal.SecureStringToGlobalAllocUnicode(password);
        try
        {
            var characters = new char[password.Length];
            Marshal.Copy(memory, characters, 0, characters.Length);
            return characters;
        }
        finally { Marshal.ZeroFreeGlobalAllocUnicode(memory); }
    }

    public static bool AreEqual(SecureString first, SecureString second)
    {
        if (first.Length != second.Length) return false;
        char[] a = CopyPassword(first);
        char[] b = CopyPassword(second);
        try
        {
            int difference = 0;
            for (int index = 0; index < a.Length; index++)
                difference |= a[index] ^ b[index];
            return difference == 0;
        }
        finally
        {
            Array.Clear(a, 0, a.Length);
            Array.Clear(b, 0, b.Length);
        }
    }

    public static byte[] Export(RSA rsa, SecureString password)
    {
        char[] characters = CopyPassword(password);
        try
        {
            return rsa.ExportEncryptedPkcs8PrivateKey(characters,
                new PbeParameters(PbeEncryptionAlgorithm.Aes256Cbc, HashAlgorithmName.SHA256, 600000));
        }
        finally { Array.Clear(characters, 0, characters.Length); }
    }

    public static void Import(RSA rsa, byte[] encrypted, SecureString password)
    {
        char[] characters = CopyPassword(password);
        try
        {
            int bytesRead;
            rsa.ImportEncryptedPkcs8PrivateKey(characters, encrypted, out bytesRead);
            if (bytesRead != encrypted.Length) throw new CryptographicException("Invalid recovery key file.");
        }
        finally { Array.Clear(characters, 0, characters.Length); }
    }
}
'@
}

function Get-WuWaPublisherTrust {
    $primary = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'update-publisher-key.txt')).Trim()
    $recoveryPath = Join-Path $PSScriptRoot 'recovery-public-key.txt'
    $recovery = if (Test-Path -LiteralPath $recoveryPath -PathType Leaf) { [IO.File]::ReadAllText($recoveryPath).Trim() }
    foreach ($encoded in @($primary, $recovery) | Where-Object { $_ }) {
        $bytes = [Convert]::FromBase64String($encoded)
        if ($bytes.Length -lt 256 -or $bytes.Length -gt 2048) { throw 'Invalid publisher public key.' }
    }
    if (!$primary) { throw 'The primary publisher public key is missing.' }
    return @{ Primary = $primary; Recovery = $recovery }
}

function Open-WuWaReleaseSigner([string] $RecoveryKeyFile, [SecureString] $RecoveryPassphrase) {
    $trust = Get-WuWaPublisherTrust
    if ($RecoveryKeyFile) {
        if (!$trust.Recovery) { throw 'Enroll the recovery public key before signing with the backup.' }
        Initialize-WuWaEncryptedKeys
        $rsa = [Security.Cryptography.RSA]::Create()
        $entered = $null
        try {
            if (!$RecoveryPassphrase) { $entered = Read-Host 'Recovery key passphrase' -AsSecureString }
            $path = (Resolve-Path -LiteralPath $RecoveryKeyFile).Path
            [WuWaEncryptedKeys]::Import($rsa, [IO.File]::ReadAllBytes($path), ($RecoveryPassphrase ?? $entered))
            $expected = $trust.Recovery
        } catch {
            $rsa.Dispose()
            throw
        } finally {
            if ($entered) { $entered.Dispose() }
        }
    } else {
        $key = Open-WuWaPublisherKey
        try { $rsa = [Security.Cryptography.RSACng]::new($key) }
        finally { $key.Dispose() }
        $expected = $trust.Primary
    }
    if ([Convert]::ToBase64String($rsa.ExportSubjectPublicKeyInfo()) -cne $expected) {
        $rsa.Dispose()
        throw 'The selected signing key does not match this project''s trusted key.'
    }
    return $rsa
}
