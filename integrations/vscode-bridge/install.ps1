$ErrorActionPreference = 'Stop'

$code = Get-Command code -ErrorAction SilentlyContinue
if (-not $code) {
    throw 'VS Code command line is unavailable. Install VS Code and enable its code command first.'
}

$root = Join-Path ([System.IO.Path]::GetTempPath()) ("fixlab-adt-bridge-" + [guid]::NewGuid().ToString('N'))
$extension = Join-Path $root 'extension'
New-Item -ItemType Directory -Path $extension -Force | Out-Null
try {
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'package.json') -Destination $extension
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'extension.js') -Destination $extension
    $types = Join-Path $root '[Content_Types].xml'
    $manifest = Join-Path $root 'extension.vsixmanifest'
    @'
<?xml version="1.0" encoding="utf-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="json" ContentType="application/json" />
  <Default Extension="js" ContentType="application/javascript" />
  <Default Extension="vsixmanifest" ContentType="text/xml" />
</Types>
'@ | Set-Content -LiteralPath $types -Encoding UTF8
    @'
<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011">
  <Metadata>
    <Identity Language="en-US" Id="sap-adt-bridge" Version="0.1.0" Publisher="fixlab-local" />
    <DisplayName>FixLab SAP ADT Bridge</DisplayName>
    <Description xml:space="preserve">Open the SAP ADT New Destination wizard from FixLab.</Description>
  </Metadata>
  <Installation><InstallationTarget Id="Microsoft.VisualStudio.Code" Version="[1.85.0,)" /></Installation>
  <Dependencies />
  <Assets><Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true" /></Assets>
</PackageManifest>
'@ | Set-Content -LiteralPath $manifest -Encoding UTF8
    $zip = Join-Path $root 'bridge.zip'
    $vsix = Join-Path $root 'bridge.vsix'
    Compress-Archive -LiteralPath $types, $manifest, $extension -DestinationPath $zip
    Move-Item -LiteralPath $zip -Destination $vsix
    & $code.Source --install-extension $vsix
    if ($LASTEXITCODE -ne 0) {
        throw 'VS Code could not install the FixLab SAP ADT bridge.'
    }
}
finally {
    Remove-Item -LiteralPath $root -Recurse -Force
}
