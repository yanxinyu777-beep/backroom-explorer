param([Parameter(Mandatory = $true)][string]$ManifestPath)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
$null = [Windows.Storage.Streams.IRandomAccessStreamWithContentType, Windows.Storage.Streams, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Foundation, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Imaging.SoftwareBitmap, Windows.Foundation, ContentType = WindowsRuntime]
$null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
$null = [Windows.Media.Ocr.OcrResult, Windows.Foundation, ContentType = WindowsRuntime]

$taskBridge = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Count -eq 1 -and
  $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
} | Select-Object -First 1
function Wait-WinRtResult($Operation, [Type]$ResultType) {
  $ocrTask = $taskBridge.MakeGenericMethod($ResultType).Invoke($null, @($Operation))
  $ocrTask.Wait()
  return $ocrTask.Result
}

$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
if ($null -eq $engine) {
  $languages = [Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages
  if ($languages.Count -gt 0) { $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($languages[0]) }
}
if ($null -eq $engine) { throw 'Native OCR recognizer unavailable' }
$manifest = Get-Content -LiteralPath $ManifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
$results = @()
foreach ($region in $manifest.regions) {
  $ocrStream = $null
  $ocrBitmap = $null
  try {
    $ocrFile = Wait-WinRtResult ([Windows.Storage.StorageFile]::GetFileFromPathAsync($region.path)) ([Windows.Storage.StorageFile])
    $ocrStream = Wait-WinRtResult ($ocrFile.OpenReadAsync()) ([Windows.Storage.Streams.IRandomAccessStreamWithContentType])
    $decoder = Wait-WinRtResult ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($ocrStream)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $ocrBitmap = Wait-WinRtResult ($decoder.GetSoftwareBitmapAsync(
      [Windows.Graphics.Imaging.BitmapPixelFormat]::Bgra8,
      [Windows.Graphics.Imaging.BitmapAlphaMode]::Premultiplied)) ([Windows.Graphics.Imaging.SoftwareBitmap])
    if ($ocrBitmap.PixelWidth -gt [Windows.Media.Ocr.OcrEngine]::MaxImageDimension -or
      $ocrBitmap.PixelHeight -gt [Windows.Media.Ocr.OcrEngine]::MaxImageDimension) { throw 'OCR input dimension exceeded' }
    $recognized = Wait-WinRtResult ($engine.RecognizeAsync($ocrBitmap)) ([Windows.Media.Ocr.OcrResult])
    $lines = @($recognized.Lines | ForEach-Object {
      $ocrLine = $_
      $words = @($ocrLine.Words | ForEach-Object {
        @{ text = $_.Text; x = $_.BoundingRect.X; y = $_.BoundingRect.Y;
          width = $_.BoundingRect.Width; height = $_.BoundingRect.Height }
      })
      @{ text = $ocrLine.Text; words = $words }
    })
    $results += @{ id = $region.id; text = $recognized.Text; width = $ocrBitmap.PixelWidth;
      height = $ocrBitmap.PixelHeight; lines = $lines }
  } finally {
    if ($null -ne $ocrBitmap) { $ocrBitmap.Dispose() }
    if ($null -ne $ocrStream) { $ocrStream.Dispose() }
  }
}
@{ available = $true; language = $engine.RecognizerLanguage.LanguageTag;
  version = 'windows-media-ocr-v1'; results = $results } | ConvertTo-Json -Depth 12 -Compress
