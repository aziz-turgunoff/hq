# Stores a secret as a User-scope environment variable. Prints only "Saved <VAR>".
param([Parameter(Mandatory = $true)][string]$Name)

function ConvertTo-PlainText([System.Security.SecureString]$s) {
  $b = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)
  try { [Runtime.InteropServices.Marshal]::PtrToStringBSTR($b) }
  finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b) }
}

$first = ConvertTo-PlainText (Read-Host "Value for $Name" -AsSecureString)
$second = ConvertTo-PlainText (Read-Host "Repeat value" -AsSecureString)
if ($first -ne $second) { Write-Error "Values do not match. Nothing saved."; exit 1 }
if ([string]::IsNullOrEmpty($first)) { Write-Error "Empty value. Nothing saved."; exit 1 }

[Environment]::SetEnvironmentVariable($Name, $first, 'User')
Write-Output "Saved $Name"
