$ErrorActionPreference = 'Stop'
$taskRoot = Split-Path -Parent $PSScriptRoot
$modelRoot = Join-Path $taskRoot '.cache/models/yolos-tiny'
$revision = 'e2f9c7673f0fa61849efe2b56a0d7774779ebb9d'
$baseUrl = "https://huggingface.co/Xenova/yolos-tiny/resolve/$revision"
New-Item -ItemType Directory -Path (Join-Path $modelRoot 'onnx') -Force | Out-Null
# Pinned upstream files, no scripts or remote model code. Full precision is only 26 MB.
$hashes = @{
    'config.json' = 'ce8640ba6bd97a7b36ccf2d0dba9a6ac233211e2dc0c5dc4c63d922e80338c08'
    'preprocessor_config.json' = 'b010730968cdbccf8767b61b0a8e903396d831fd97f3c44cc9f0c0437deb7b7f'
    'onnx/model.onnx' = '0dbdd37573fb6b6ed836aa980ab729c81b659deec900799f37b6a09a57762e88'
}
foreach ($asset in @('config.json', 'preprocessor_config.json', 'onnx/model.onnx')) {
    $target = Join-Path $modelRoot $asset
    $valid = (Test-Path -LiteralPath $target) -and ((Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash.ToLowerInvariant() -eq $hashes[$asset])
    if (-not $valid) {
        $partial = "$target.download"
        Invoke-WebRequest -Uri "$baseUrl/$asset" -OutFile $partial -TimeoutSec 60
        if ((Get-FileHash -LiteralPath $partial -Algorithm SHA256).Hash.ToLowerInvariant() -ne $hashes[$asset]) { throw "Checksum mismatch: $asset" }
        Move-Item -LiteralPath $partial -Destination $target -Force
    }
}
$actualHash = (Get-FileHash -LiteralPath (Join-Path $modelRoot 'onnx/model.onnx') -Algorithm SHA256).Hash.ToLowerInvariant()
$expectedHash = '0dbdd37573fb6b6ed836aa980ab729c81b659deec900799f37b6a09a57762e88'
if ($actualHash -ne $expectedHash) { throw 'Detector model checksum mismatch. Do not load this model.' }
Write-Output "Image detector assets verified: $modelRoot"
