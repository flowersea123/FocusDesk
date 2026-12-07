# Local Windows OCR over the existing captured JPEG. No desktop/window reads or files.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$stream = $null
$bitmap = $null
$writer = $null
try {
    Add-Type -AssemblyName System.Runtime.WindowsRuntime
    $null = [Windows.Storage.Streams.InMemoryRandomAccessStream, Windows.Storage.Streams, ContentType=WindowsRuntime]
    $null = [Windows.Storage.Streams.DataWriter, Windows.Storage.Streams, ContentType=WindowsRuntime]
    $null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
    $null = [Windows.Graphics.Imaging.SoftwareBitmap, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
    $null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]
    $null = [Windows.Media.Ocr.OcrResult, Windows.Foundation, ContentType=WindowsRuntime]
    $asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
        $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Count -eq 1 -and
        $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
    } | Select-Object -First 1
    function Await($operation, [Type]$resultType) {
        $task = $asTask.MakeGenericMethod($resultType).Invoke($null, @($operation))
        $task.Wait()
        return $task.Result
    }
    $encoded = [Console]::In.ReadToEnd()
    if ($encoded.Length -gt 1398112) { throw 'Image too large' }
    $bytes = [Convert]::FromBase64String($encoded)
    $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
    if ($null -eq $engine) { throw 'No installed user OCR language' }
    $stream = New-Object Windows.Storage.Streams.InMemoryRandomAccessStream
    $writer = New-Object Windows.Storage.Streams.DataWriter($stream)
    $writer.WriteBytes($bytes)
    $null = Await ($writer.StoreAsync()) ([UInt32])
    $null = $writer.DetachStream()
    $writer.Dispose()
    $writer = $null
    $stream.Seek(0)
    $decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
    if ($decoder.PixelWidth -gt [Windows.Media.Ocr.OcrEngine]::MaxImageDimension -or
        $decoder.PixelHeight -gt [Windows.Media.Ocr.OcrEngine]::MaxImageDimension) { throw 'Unsupported OCR dimensions' }
    $bitmap = Await ($decoder.GetSoftwareBitmapAsync([Windows.Graphics.Imaging.BitmapPixelFormat]::Gray8,
        [Windows.Graphics.Imaging.BitmapAlphaMode]::Ignore)) ([Windows.Graphics.Imaging.SoftwareBitmap])
    $result = Await ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
    if ($result.Lines.Count -gt 100) { throw 'Too many lines for a complete privacy check' }
    $boxes = @()
    foreach ($line in $result.Lines) {
        # A truncated line is not a complete supporting quote; omit it rather than inventing a prefix.
        if ($line.Text.Length -gt 240) { throw 'Line too long for a complete privacy check' }
        if ([String]::IsNullOrWhiteSpace($line.Text) -or $line.Words.Count -eq 0) { continue }
        $left = [Double]::PositiveInfinity
        $top = [Double]::PositiveInfinity
        $right = 0.0
        $bottom = 0.0
        foreach ($word in $line.Words) {
            $r = $word.BoundingRect
            $left = [Math]::Min($left, $r.X)
            $top = [Math]::Min($top, $r.Y)
            $right = [Math]::Max($right, $r.X + $r.Width)
            $bottom = [Math]::Max($bottom, $r.Y + $r.Height)
        }
        $boxes += @{text=$line.Text; x=$left; y=($top+$bottom)/2; width=$right-$left; height=$bottom-$top}
    }
    # Geometry uses the exact input JPEG dimensions and center-y, matching the shared readers.
    [Console]::WriteLine((@{width=$bitmap.PixelWidth; height=$bitmap.PixelHeight; boxes=@($boxes)} | ConvertTo-Json -Depth 5 -Compress))
} catch {
    # Missing language packs, unsupported Windows editions and app control all abstain locally.
    [Console]::WriteLine('null')
} finally {
    if ($null -ne $writer) { $writer.Dispose() }
    if ($null -ne $bitmap) { $bitmap.Dispose() }
    if ($null -ne $stream) { $stream.Dispose() }
}
