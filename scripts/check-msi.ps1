# Fails unless the folder holds one MSI and it skips the system restore point
# (MSIFASTINSTALL=1, src-tauri/windows/installer.wxs): where Windows cannot make one,
# the update hangs for half an hour and gives up (TOD-198). Reads the MSI itself, since
# the source being there does not prove that the bundler took it in (TOD-199).
param([Parameter(Mandatory)][string]$Folder)
$ErrorActionPreference = "Stop"

$msi = @(Get-ChildItem -LiteralPath $Folder -Filter *.msi)
if ($msi.Count -ne 1) { Write-Output "::error::$($msi.Count) fichier(s) .msi dans $Folder au lieu d'un"; exit 1 }

function Invoke-Com($object, $name, $kind, $arguments) {
  $object.GetType().InvokeMember($name, $kind, $null, $object, $arguments)
}
$installer = New-Object -ComObject WindowsInstaller.Installer
$database = Invoke-Com $installer "OpenDatabase" "InvokeMethod" @($msi[0].FullName, 0) # 0: read only
$view = Invoke-Com $database "OpenView" "InvokeMethod" @("SELECT ``Value`` FROM ``Property`` WHERE ``Property`` = 'MSIFASTINSTALL'")
[void](Invoke-Com $view "Execute" "InvokeMethod" $null)
$record = Invoke-Com $view "Fetch" "InvokeMethod" $null
$value = if ($null -eq $record) { "absent" } else { Invoke-Com $record "StringData" "GetProperty" @(1) }

if ($value -ne "1") { Write-Output "::error::MSIFASTINSTALL = $value dans $($msi[0].Name), au lieu de 1"; exit 1 }
Write-Output "$($msi[0].Name) : MSIFASTINSTALL = 1"
