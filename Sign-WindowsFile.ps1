[CmdletBinding(DefaultParameterSetName = 'CertificateStore')]
param(
    [Parameter(Mandatory)] [string] $File,
    [Parameter(Mandatory)] [string] $SignTool,
    [Parameter(Mandatory, ParameterSetName = 'CertificateStore')]
    [ValidatePattern('^[A-Fa-f0-9]{40}$')] [string] $CertificateThumbprint,
    [Parameter(ParameterSetName = 'CertificateStore')] [switch] $MachineCertificate,
    [Parameter(Mandatory, ParameterSetName = 'ArtifactSigning')] [string] $ArtifactSigningDlib,
    [Parameter(Mandatory, ParameterSetName = 'ArtifactSigning')] [string] $ArtifactSigningMetadata,
    [uri] $TimestampUrl
)

$ErrorActionPreference = 'Stop'
$tool = (Resolve-Path -LiteralPath $SignTool).Path
$binary = (Resolve-Path -LiteralPath $File).Path
$signArguments = @('sign', '/fd', 'SHA256', '/td', 'SHA256')
if ($PSCmdlet.ParameterSetName -eq 'ArtifactSigning') {
    $signArguments += @('/dlib', (Resolve-Path -LiteralPath $ArtifactSigningDlib).Path,
        '/dmdf', (Resolve-Path -LiteralPath $ArtifactSigningMetadata).Path)
    if (!$TimestampUrl) { $TimestampUrl = 'http://timestamp.acs.microsoft.com' }
} else {
    if ($MachineCertificate) { $signArguments += '/sm' }
    $signArguments += @('/sha1', $CertificateThumbprint)
    if (!$TimestampUrl) { $TimestampUrl = 'http://timestamp.digicert.com' }
}
if (!$TimestampUrl.IsAbsoluteUri -or $TimestampUrl.Scheme -notin @('http','https')) { throw 'Invalid timestamp URL.' }
& $tool @signArguments /tr $TimestampUrl.AbsoluteUri $binary
if ($LASTEXITCODE -ne 0) { throw "Authenticode signing failed for $binary." }
& $tool verify /pa /all /tw $binary
if ($LASTEXITCODE -ne 0) { throw "Windows could not verify the timestamped Authenticode signature for $binary." }
