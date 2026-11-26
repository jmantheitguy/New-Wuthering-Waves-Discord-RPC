function Open-WuWaPublisherKey {
    $keyName = 'WuWaPresence.ReleasePublisher.v1'
    $provider = [Security.Cryptography.CngProvider]::MicrosoftSoftwareKeyStorageProvider
    if ([Security.Cryptography.CngKey]::Exists($keyName, $provider)) {
        return [Security.Cryptography.CngKey]::Open($keyName, $provider)
    }
    $settings = [Security.Cryptography.CngKeyCreationParameters]::new()
    $settings.Provider = $provider
    $settings.KeyUsage = [Security.Cryptography.CngKeyUsages]::Signing
    $settings.ExportPolicy = [Security.Cryptography.CngExportPolicies]::None
    $settings.Parameters.Add([Security.Cryptography.CngProperty]::new(
        'Length', [BitConverter]::GetBytes(3072), [Security.Cryptography.CngPropertyOptions]::None))
    return [Security.Cryptography.CngKey]::Create([Security.Cryptography.CngAlgorithm]::Rsa, $keyName, $settings)
}
