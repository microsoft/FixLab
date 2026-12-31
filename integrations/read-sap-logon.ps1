$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)

function Read-Landscape([string] $Path) {
    $settings = [System.Xml.XmlReaderSettings]::new()
    $settings.DtdProcessing = [System.Xml.DtdProcessing]::Prohibit
    $settings.XmlResolver = $null
    $settings.MaxCharactersInDocument = 10485760
    $document = [System.Xml.XmlDocument]::new()
    $document.XmlResolver = $null
    $reader = [System.Xml.XmlReader]::Create($Path, $settings)
    try {
        $document.Load($reader)
    } finally {
        $reader.Dispose()
    }
    return $document
}

$landscape = Join-Path $env:APPDATA 'SAP\Common\SAPUILandscape.xml'
if (-not (Test-Path -LiteralPath $landscape -PathType Leaf)) {
    @{ systems = @(); warning = 'SAP Logon landscape was not found in the default location.' } |
        ConvertTo-Json -Compress
    return
}

$document = Read-Landscape $landscape
$documents = [System.Collections.Generic.List[System.Xml.XmlDocument]]::new()
$documents.Add($document)
$warning = ''
$includes = @($document.SelectNodes("//*[local-name()='Includes']/*[local-name()='Include']"))
if ($includes.Count -gt 8) {
    $warning = 'Some shared landscapes were skipped because the include limit was reached.'
}
foreach ($include in ($includes | Select-Object -First 8)) {
    $uri = $null
    $url = $include.GetAttribute('url')
    if (-not [Uri]::TryCreate($url, [UriKind]::Absolute, [ref] $uri) -or -not $uri.IsFile) {
        $warning = 'Some shared landscapes use unsupported locations.'
        continue
    }
    try {
        $documents.Add((Read-Landscape $uri.LocalPath))
    } catch {
        $warning = 'Some shared landscapes could not be read.'
    }
}

$names = [System.Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
foreach ($item in $documents) {
    foreach ($service in $item.SelectNodes("//*[local-name()='Services']/*[local-name()='Service']")) {
        $name = $service.GetAttribute('name').Trim()
        if ($service.GetAttribute('type') -eq 'SAPGUI' -and
            $name.Length -gt 0 -and $name.Length -le 200 -and
            $name -notmatch '[\x00-\x1f]' -and $names.Count -lt 1000) {
            [void] $names.Add($name)
        }
    }
}
@{ systems = @($names | Sort-Object); warning = $warning } | ConvertTo-Json -Compress
