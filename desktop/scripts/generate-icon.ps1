param(
  [string]$Source = (Join-Path $PSScriptRoot "..\..\public\logo.png"),
  [string]$BuildIcon = (Join-Path $PSScriptRoot "..\build\icon.ico"),
  [string]$RuntimeIcon = (Join-Path $PSScriptRoot "..\assets\icon.ico"),
  [string]$Preview = (Join-Path $PSScriptRoot "..\build\icon-preview.png")
)

$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Drawing

function Get-IcoBitmapBytes {
  param(
    [System.Drawing.Bitmap]$Bitmap,
    [int]$Size
  )

  $rectangle = [System.Drawing.Rectangle]::new(0, 0, $Size, $Size)
  $bitmapData = $Bitmap.LockBits(
    $rectangle,
    [System.Drawing.Imaging.ImageLockMode]::ReadOnly,
    [System.Drawing.Imaging.PixelFormat]::Format32bppArgb
  )

  try {
    $stride = $bitmapData.Stride
    $pixels = [byte[]]::new($stride * $Size)
    [System.Runtime.InteropServices.Marshal]::Copy($bitmapData.Scan0, $pixels, 0, $pixels.Length)
  }
  finally {
    $Bitmap.UnlockBits($bitmapData)
  }

  $stream = [System.IO.MemoryStream]::new()
  $writer = [System.IO.BinaryWriter]::new($stream)

  try {
    $writer.Write([uint32]40)
    $writer.Write([int32]$Size)
    $writer.Write([int32]($Size * 2))
    $writer.Write([uint16]1)
    $writer.Write([uint16]32)
    $writer.Write([uint32]0)
    $writer.Write([uint32]($Size * $Size * 4))
    $writer.Write([int32]0)
    $writer.Write([int32]0)
    $writer.Write([uint32]0)
    $writer.Write([uint32]0)

    for ($row = $Size - 1; $row -ge 0; $row--) {
      $writer.Write([byte[]]$pixels, $row * $stride, $Size * 4)
    }

    $maskStride = [int]([Math]::Ceiling($Size / 32.0) * 4)
    for ($row = $Size - 1; $row -ge 0; $row--) {
      $mask = [byte[]]::new($maskStride)

      for ($column = 0; $column -lt $Size; $column++) {
        $alpha = $pixels[$row * $stride + ($column * 4) + 3]
        if ($alpha -eq 0) {
          $maskIndex = [int][Math]::Floor($column / 8)
          $mask[$maskIndex] = [byte]($mask[$maskIndex] -bor (0x80 -shr ($column % 8)))
        }
      }

      $writer.Write($mask)
    }

    $writer.Flush()
    return $stream.ToArray()
  }
  finally {
    $writer.Dispose()
    $stream.Dispose()
  }
}

$sourcePath = [System.IO.Path]::GetFullPath($Source)
$buildIconPath = [System.IO.Path]::GetFullPath($BuildIcon)
$runtimeIconPath = [System.IO.Path]::GetFullPath($RuntimeIcon)
$previewPath = [System.IO.Path]::GetFullPath($Preview)

if (-not (Test-Path -LiteralPath $sourcePath -PathType Leaf)) {
  throw "Logo source not found: $sourcePath"
}

[System.IO.Directory]::CreateDirectory([System.IO.Path]::GetDirectoryName($buildIconPath)) | Out-Null
[System.IO.Directory]::CreateDirectory([System.IO.Path]::GetDirectoryName($runtimeIconPath)) | Out-Null
[System.IO.Directory]::CreateDirectory([System.IO.Path]::GetDirectoryName($previewPath)) | Out-Null

$sourceImage = [System.Drawing.Image]::FromFile($sourcePath)
$canvas = [System.Drawing.Bitmap]::new(
  256,
  256,
  [System.Drawing.Imaging.PixelFormat]::Format32bppArgb
)

try {
  $graphics = [System.Drawing.Graphics]::FromImage($canvas)

  try {
    $graphics.Clear([System.Drawing.Color]::Transparent)
    $graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $graphics.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $graphics.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality

    $radius = 46
    $diameter = $radius * 2
    $backgroundPath = [System.Drawing.Drawing2D.GraphicsPath]::new()
    $backgroundPath.AddArc(0, 0, $diameter, $diameter, 180, 90)
    $backgroundPath.AddArc(256 - $diameter, 0, $diameter, $diameter, 270, 90)
    $backgroundPath.AddArc(256 - $diameter, 256 - $diameter, $diameter, $diameter, 0, 90)
    $backgroundPath.AddArc(0, 256 - $diameter, $diameter, $diameter, 90, 90)
    $backgroundPath.CloseFigure()

    $backgroundBrush = [System.Drawing.Drawing2D.LinearGradientBrush]::new(
      [System.Drawing.Rectangle]::new(0, 0, 256, 256),
      [System.Drawing.ColorTranslator]::FromHtml("#FFFBF6"),
      [System.Drawing.ColorTranslator]::FromHtml("#EDE0CF"),
      45.0
    )
    $graphics.FillPath($backgroundBrush, $backgroundPath)

    $borderBrush = [System.Drawing.SolidBrush]::new([System.Drawing.Color]::FromArgb(42, 139, 107, 70))
    $innerBorderPath = [System.Drawing.Drawing2D.GraphicsPath]::new()
    $innerRadius = 40
    $innerDiameter = $innerRadius * 2
    $innerBorderPath.AddArc(6, 6, $innerDiameter, $innerDiameter, 180, 90)
    $innerBorderPath.AddArc(244 - $innerDiameter, 6, $innerDiameter, $innerDiameter, 270, 90)
    $innerBorderPath.AddArc(244 - $innerDiameter, 244 - $innerDiameter, $innerDiameter, $innerDiameter, 0, 90)
    $innerBorderPath.AddArc(6, 244 - $innerDiameter, $innerDiameter, $innerDiameter, 90, 90)
    $innerBorderPath.CloseFigure()
    $graphics.DrawPath([System.Drawing.Pen]::new($borderBrush, 2), $innerBorderPath)

    $cropX = 176
    $cropY = 0
    $cropWidth = 530
    $cropHeight = 470
    $targetWidth = 200
    $targetHeight = [int][Math]::Round($targetWidth * ($cropHeight / $cropWidth))
    $targetX = [int][Math]::Round((256 - $targetWidth) / 2)
    $targetY = [int][Math]::Round((256 - $targetHeight) / 2)

    $imageAttributes = [System.Drawing.Imaging.ImageAttributes]::new()
    $imageAttributes.SetWrapMode([System.Drawing.Drawing2D.WrapMode]::TileFlipXY)
    $graphics.DrawImage(
      $sourceImage,
      [System.Drawing.Rectangle]::new($targetX, $targetY, $targetWidth, $targetHeight),
      $cropX,
      $cropY,
      $cropWidth,
      $cropHeight,
      [System.Drawing.GraphicsUnit]::Pixel,
      $imageAttributes
    )

    $imageAttributes.Dispose()
    $borderBrush.Dispose()
    $backgroundBrush.Dispose()
    $innerBorderPath.Dispose()
    $backgroundPath.Dispose()
  }
  finally {
    $graphics.Dispose()
  }

  $canvas.Save($previewPath, [System.Drawing.Imaging.ImageFormat]::Png)

  $sizes = @(16, 24, 32, 48, 64, 128, 256)
  $payloads = [System.Collections.Generic.List[byte[]]]::new()
  $pngStream = [System.IO.MemoryStream]::new()

  try {
    $canvas.Save($pngStream, [System.Drawing.Imaging.ImageFormat]::Png)
    $pngBytes = $pngStream.ToArray()
  }
  finally {
    $pngStream.Dispose()
  }

  foreach ($size in $sizes) {
    if ($size -eq 256) {
      $payloads.Add($pngBytes)
      continue
    }

    $bitmap = [System.Drawing.Bitmap]::new(
      $size,
      $size,
      [System.Drawing.Imaging.PixelFormat]::Format32bppArgb
    )

    try {
      $resizeGraphics = [System.Drawing.Graphics]::FromImage($bitmap)
      try {
        $resizeGraphics.Clear([System.Drawing.Color]::Transparent)
        $resizeGraphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
        $resizeGraphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
        $resizeGraphics.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
        $resizeGraphics.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
        $resizeGraphics.DrawImage($canvas, 0, 0, $size, $size)
      }
      finally {
        $resizeGraphics.Dispose()
      }

      $payloads.Add((Get-IcoBitmapBytes -Bitmap $bitmap -Size $size))
    }
    finally {
      $bitmap.Dispose()
    }
  }
}
finally {
  $canvas.Dispose()
  $sourceImage.Dispose()
}

$iconStream = [System.IO.MemoryStream]::new()
$iconWriter = [System.IO.BinaryWriter]::new($iconStream)

try {
  $iconWriter.Write([uint16]0)
  $iconWriter.Write([uint16]1)
  $iconWriter.Write([uint16]$sizes.Count)

  $offset = 6 + (16 * $sizes.Count)
  for ($index = 0; $index -lt $sizes.Count; $index++) {
    $size = $sizes[$index]
    $payload = $payloads[$index]
    $dimension = if ($size -eq 256) { [byte]0 } else { [byte]$size }

    $iconWriter.Write($dimension)
    $iconWriter.Write($dimension)
    $iconWriter.Write([byte]0)
    $iconWriter.Write([byte]0)
    $iconWriter.Write([uint16]1)
    $iconWriter.Write([uint16]32)
    $iconWriter.Write([uint32]$payload.Length)
    $iconWriter.Write([uint32]$offset)
    $offset += $payload.Length
  }

  foreach ($payload in $payloads) {
    $iconWriter.Write($payload)
  }

  $iconWriter.Flush()
  $iconBytes = $iconStream.ToArray()
}
finally {
  $iconWriter.Dispose()
  $iconStream.Dispose()
}

[System.IO.File]::WriteAllBytes($buildIconPath, $iconBytes)
[System.IO.File]::WriteAllBytes($runtimeIconPath, $iconBytes)

Write-Output "Created $buildIconPath"
Write-Output "Created $runtimeIconPath"
Write-Output "Created $previewPath"
Write-Output ("ICO sizes: " + ($sizes -join ", "))
