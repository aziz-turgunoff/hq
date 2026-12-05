# Sets an Edge Function secret on the HQ360 Supabase project. Prints only the status.
param([Parameter(Mandatory = $true)][string]$Name)

$ref = 'svqldsxelocvsslgifpn'
$token = $env:SUPABASE_ACCESS_TOKEN
if (-not $token) { $token = [Environment]::GetEnvironmentVariable('SUPABASE_ACCESS_TOKEN', 'User') }
if (-not $token) { Write-Error "SUPABASE_ACCESS_TOKEN is not set. Run tools/set-env-secret.ps1 -Name SUPABASE_ACCESS_TOKEN."; exit 1 }

$secure = Read-Host "Value for $Name" -AsSecureString
$b = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
try { $value = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($b) }
finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b) }
if ([string]::IsNullOrEmpty($value)) { Write-Error "Empty value. Nothing sent."; exit 1 }

$body = ConvertTo-Json -InputObject @(@{ name = $Name; value = $value }) -Compress
try {
  Invoke-RestMethod -Method Post -Uri "https://api.supabase.com/v1/projects/$ref/secrets" `
    -Headers @{ Authorization = "Bearer $token" } -ContentType 'application/json' -Body $body | Out-Null
  Write-Output "Set $Name (status: OK)"
} catch {
  $code = $_.Exception.Response.StatusCode.value__
  Write-Error "Failed to set $Name (HTTP $code)"
  exit 1
}
