# Draws the HQ360 app icons (yellow "HQ360" on dark). Output: web/public/icons.
Add-Type -AssemblyName System.Drawing
$out = Join-Path $PSScriptRoot "../web/public/icons"
New-Item -ItemType Directory -Force $out | Out-Null

function New-Icon([int]$size, [string]$file, [bool]$maskable) {
  $bmp = New-Object System.Drawing.Bitmap $size, $size
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = "AntiAlias"; $g.TextRenderingHint = "AntiAliasGridFit"
  $g.Clear([System.Drawing.Color]::Transparent)
  $bg = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 14, 17, 22))
  if ($maskable) { $g.FillRectangle($bg, 0, 0, $size, $size) }
  else {
    $r = [int]($size * 0.22); $p = New-Object System.Drawing.Drawing2D.GraphicsPath
    $p.AddArc(0, 0, $r * 2, $r * 2, 180, 90); $p.AddArc($size - $r * 2, 0, $r * 2, $r * 2, 270, 90)
    $p.AddArc($size - $r * 2, $size - $r * 2, $r * 2, $r * 2, 0, 90); $p.AddArc(0, $size - $r * 2, $r * 2, $r * 2, 90, 90)
    $p.CloseFigure(); $g.FillPath($bg, $p)
  }
  # Yellow badge, kept inside the maskable safe zone (centre 80%).
  $inner = if ($maskable) { $size * 0.56 } else { $size * 0.72 }
  $x = ($size - $inner) / 2
  $yellow = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 245, 180, 0))
  $br = [int]($inner * 0.24); $q = New-Object System.Drawing.Drawing2D.GraphicsPath
  $q.AddArc($x, $x, $br * 2, $br * 2, 180, 90); $q.AddArc($x + $inner - $br * 2, $x, $br * 2, $br * 2, 270, 90)
  $q.AddArc($x + $inner - $br * 2, $x + $inner - $br * 2, $br * 2, $br * 2, 0, 90); $q.AddArc($x, $x + $inner - $br * 2, $br * 2, $br * 2, 90, 90)
  $q.CloseFigure(); $g.FillPath($yellow, $q)
  $font = New-Object System.Drawing.Font ("Segoe UI Black", [single]($inner * 0.25), [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
  $sf = New-Object System.Drawing.StringFormat; $sf.FormatFlags = [System.Drawing.StringFormatFlags]::NoWrap; $sf.Alignment = "Center"; $sf.LineAlignment = "Center"
  $ink = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 26, 20, 0))
  $g.DrawString("HQ360", $font, $ink, (New-Object System.Drawing.RectangleF ([single]$x, [single]($x + $inner * 0.02), [single]$inner, [single]$inner)), $sf)
  $g.Dispose(); $bmp.Save((Join-Path $out $file), [System.Drawing.Imaging.ImageFormat]::Png); $bmp.Dispose()
}

New-Icon 192 "icon-192.png" $false
New-Icon 512 "icon-512.png" $false
New-Icon 512 "maskable-512.png" $true
New-Icon 180 "apple-touch-icon.png" $true
Get-ChildItem $out | Select-Object Name, Length
