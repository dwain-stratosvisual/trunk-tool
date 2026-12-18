<#
 =====================================================================================
  TRUNK TOOL for Windows - VLAN trunk setup with Hyper-V, for any wired adapter
 =====================================================================================
  Double-click TrunkTool.bat. Pick a show, a person and an adapter, check the names
  and IPs, then click "Trunk mode". Click "Normal mode" to use the same adapter as a
  plain network adapter again (internet, DHCP) - the auto-repair then stays out of it.

  Command line (Administrator):
    TrunkTool.ps1                 open the window
    TrunkTool.ps1 -Mode Trunk     apply the saved trunk settings, no window
    TrunkTool.ps1 -Mode Normal    put the adapter back to normal, no window
    TrunkTool.ps1 -Repair         used by the auto-repair task
 =====================================================================================
#>
param([switch]$Repair, [ValidateSet("Trunk", "Normal")][string]$Mode)

$Embedded = $null   # EMBEDDED-SHOW (exported scripts put a show and person here)

$SwitchName = "vlan_vswitch"
$DataDir    = "C:\ProgramData\TrunkTool"
$Settings   = "$DataDir\settings.json"
$LogFile    = "$DataDir\trunktool.log"
$TaskName   = "Trunk Tool repair"
$TaskCopy   = "$DataDir\TrunkTool.ps1"
$ToolDir    = if ($PSCommandPath) { Split-Path $PSCommandPath } else { $PWD.Path }

# ---------- Administrator ----------
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) {
 if ($PSCommandPath) {
  $a = "-NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`""; if ($Mode) { $a += " -Mode $Mode" }
  Start-Process powershell.exe -Verb RunAs -ArgumentList $a; exit
 }
 Write-Host "Run PowerShell as Administrator." -ForegroundColor Red; return
}
New-Item -ItemType Directory -Path $DataDir -Force | Out-Null

$script:LogBox = $null
function Log($m) {
 $line = "$(Get-Date -Format s)  $m"
 Add-Content -Path $LogFile -Value $line
 if ($script:LogBox) { $script:LogBox.AppendText("$m`r`n"); [System.Windows.Forms.Application]::DoEvents() }
 elseif (-not $Repair) { Write-Host $m }
}

function Test-HyperV { (Get-Command Get-VMSwitch -ErrorAction SilentlyContinue) -and (Get-Service vmms -ErrorAction SilentlyContinue) }

# =====================================================================================
#  SHOWS AND SETTINGS
# =====================================================================================
function Get-ShowFiles {
 $dir = Join-Path (Split-Path $ToolDir) "shows"
 @(Get-ChildItem $dir -Filter *.json -ErrorAction SilentlyContinue | Where-Object { $_.Name -notlike "_*" } | Sort-Object Name)
}
function Read-Json($path) { Get-Content $path -Raw -ErrorAction SilentlyContinue | ConvertFrom-Json }
function Load-Settings { Read-Json $Settings }
function Save-Settings($s) { $s | ConvertTo-Json -Depth 6 | Set-Content -Path $Settings -Encoding UTF8 }

# IP for a person on a network: an override in "ips", else the subnet's first three numbers + the person's host number
function Get-PersonIp($net, $person) {
 if ($person -and $person.ips -and $person.ips.PSObject.Properties[$net.label]) { return $person.ips.($net.label) }
 if (-not $net.subnet -or -not $person) { return "" }
 (($net.subnet -split "/")[0].Split(".")[0..2] -join ".") + "." + $person.host
}

# =====================================================================================
#  ADAPTERS
# =====================================================================================
function Get-WiredAdapters { @(Get-NetAdapter -Physical -ErrorAction SilentlyContinue | Where-Object { $_.PhysicalMediaType -notmatch "802\.11|Wireless" -and $_.InterfaceDescription -notmatch "Wi-?Fi|Wireless|Bluetooth" }) }
function Find-Adapter($mac) {
 for ($i = 0; $i -lt 20; $i++) {
  $n = Get-NetAdapter -Physical -ErrorAction SilentlyContinue | Where-Object { $_.MacAddress -eq $mac } | Select-Object -First 1
  if ($n) { return $n }; Start-Sleep 1
 }
 $null
}
function Get-HvName($net) { if ([int]$net.vlan -eq 0) { $SwitchName } else { "VLAN_$($net.vlan)" } }
function Get-HostAdapter($hv) {
 $va = Get-VMNetworkAdapter -ManagementOS -Name $hv -ErrorAction SilentlyContinue | Select-Object -First 1
 if (-not $va) { return $null }
 for ($i = 0; $i -lt 15; $i++) {
  $na = Get-NetAdapter -ErrorAction SilentlyContinue | Where-Object { $_.DeviceID -eq $va.DeviceId } | Select-Object -First 1
  if ($na) { return $na }; Start-Sleep 1
 }
 $null
}

# Static IP /24, no gateway. netsh stores it like Control Panel does, so it shows in IPv4 Properties.
function Set-StaticIp($na, $ip, $label) {
 if (-not $ip) {
  $b = Get-NetAdapterBinding -InterfaceDescription $na.InterfaceDescription -ComponentID ms_tcpip -ErrorAction SilentlyContinue
  if ($b -and $b.Enabled) { Disable-NetAdapterBinding -Name $na.Name -ComponentID ms_tcpip; Log "  $label - no IP (IPv4 off)" }
  return
 }
 Enable-NetAdapterBinding -Name $na.Name -ComponentID ms_tcpip -ErrorAction SilentlyContinue
 $cur = @(Get-NetIPAddress -InterfaceIndex $na.ifIndex -AddressFamily IPv4 -ErrorAction SilentlyContinue | Where-Object { $_.PrefixOrigin -eq "Manual" })
 $reg = Get-ItemProperty "HKLM:\SYSTEM\CurrentControlSet\Services\Tcpip\Parameters\Interfaces\$($na.InterfaceGuid)" -ErrorAction SilentlyContinue
 if ($cur.Count -eq 1 -and $cur[0].IPAddress -eq $ip -and $cur[0].PrefixLength -eq 24 -and $reg -and $reg.EnableDHCP -eq 0 -and (@($reg.IPAddress) -contains $ip)) { return }
 netsh interface ipv4 set address name=$($na.ifIndex) source=static address=$ip mask=255.255.255.0 gateway=none | Out-Null
 Start-Sleep 2
 if (-not (Get-NetIPAddress -InterfaceIndex $na.ifIndex -IPAddress $ip -ErrorAction SilentlyContinue)) {
  Set-NetIPInterface -InterfaceIndex $na.ifIndex -AddressFamily IPv4 -Dhcp Disabled
  Remove-NetIPAddress -InterfaceIndex $na.ifIndex -AddressFamily IPv4 -Confirm:$false -ErrorAction SilentlyContinue
  Remove-NetRoute -InterfaceIndex $na.ifIndex -AddressFamily IPv4 -Confirm:$false -ErrorAction SilentlyContinue
  New-NetIPAddress -InterfaceIndex $na.ifIndex -IPAddress $ip -PrefixLength 24 | Out-Null
 }
 Log "  $label -> $ip/24"
}

# Rename in two passes (temporary names first) so names can swap between adapters
function Set-Names($items) {
 $todo = @($items | Where-Object { $_.Want -and $_.Want -ne "-" -and $_.Adapter.Name -ne $_.Want })
 $ours = @($todo | ForEach-Object { $_.Adapter.Name }); $n = 0
 foreach ($t in $todo) {
  if ((Get-NetAdapter -Name $t.Want -ErrorAction SilentlyContinue) -and $t.Want -notin $ours) { Log "  Skipped: another adapter is already called '$($t.Want)'"; continue }
  $n++; $t.Temp = "trunktool_tmp_$n"; Rename-NetAdapter -Name $t.Adapter.Name -NewName $t.Temp -ErrorAction SilentlyContinue
 }
 foreach ($t in @($todo | Where-Object { $_.Temp })) {
  Rename-NetAdapter -Name $t.Temp -NewName $t.Want -ErrorAction SilentlyContinue
  if (Get-NetAdapter -Name $t.Want -ErrorAction SilentlyContinue) { Log "  Named '$($t.Want)'" }
  else { Rename-NetAdapter -Name $t.Temp -NewName $t.Adapter.Name -ErrorAction SilentlyContinue; Log "  Could not rename to '$($t.Want)'" }
 }
}

# Remember the adapter's own settings before trunk mode changes them, so Normal mode can put them back
function Save-Original($s, $nic) {
 if ($s.original -and $s.original.mac -eq $nic.MacAddress) { return }
 $p = @(Get-NetAdapterAdvancedProperty -Name $nic.Name -ErrorAction SilentlyContinue)
 $o = [ordered]@{ mac = $nic.MacAddress; name = $nic.Name; props = @{} }
 foreach ($k in "*JumboPacket", "*PriorityVLANTag") { $x = $p | Where-Object { $_.RegistryKeyword -eq $k }; if ($x) { $o.props[$k] = "$($x.RegistryValue)" } }
 $eee = $p | Where-Object { $_.DisplayName -match "Energy.Efficient|Green Ethernet" } | Select-Object -First 1
 if ($eee) { $o.eeeName = $eee.DisplayName; $o.eeeValue = $eee.DisplayValue }
 $o.rsc = [bool](Get-NetAdapterRsc -Name $nic.Name -ErrorAction SilentlyContinue).IPv4Enabled
 $o.lso = [bool](Get-NetAdapterLso -Name $nic.Name -ErrorAction SilentlyContinue).IPv4Enabled
 $s | Add-Member -NotePropertyName original -NotePropertyValue ([pscustomobject]$o) -Force
 Save-Settings $s
}

# =====================================================================================
#  TRUNK MODE
# =====================================================================================
function Invoke-Trunk($s) {
 if (-not (Test-HyperV)) { Log "Hyper-V is not turned on. In Administrator PowerShell run: Enable-WindowsOptionalFeature -Online -FeatureName Microsoft-Hyper-V -All  then restart."; return $false }
 # Older Maluma setups had their own repair task - remove it so the two don't fight
 if (Get-ScheduledTask -TaskName "Maluma VLANs" -ErrorAction SilentlyContinue) { Unregister-ScheduledTask -TaskName "Maluma VLANs" -Confirm:$false; Log "Removed old 'Maluma VLANs' task" }

 $nic = Find-Adapter $s.adapterMac
 if (-not $nic) { Log "Adapter $($s.adapterDescription) is not plugged in."; return $false }
 Save-Original $s $nic

 # Virtual switch on the adapter
 $sw = Get-VMSwitch -Name $SwitchName -ErrorAction SilentlyContinue
 if (-not $sw) { Log "Creating virtual switch on $($nic.InterfaceDescription) (link drops a few seconds)"; New-VMSwitch -Name $SwitchName -NetAdapterName $nic.Name -AllowManagementOS $true | Out-Null }
 elseif ("$($sw.NetAdapterInterfaceDescription)".Trim() -ne $nic.InterfaceDescription) { Log "Moving virtual switch to $($nic.InterfaceDescription)"; Set-VMSwitch -Name $SwitchName -NetAdapterName $nic.Name -AllowManagementOS $true }

 # Adapter settings that VLAN trunks need
 if ((Get-VMSwitch -Name $SwitchName).SoftwareRscEnabled) { Set-VMSwitch -Name $SwitchName -EnableSoftwareRsc $false; Log "  Switch RSC off" }
 if ((Get-NetAdapterRsc -Name $nic.Name -ErrorAction SilentlyContinue).IPv4Enabled) { Disable-NetAdapterRsc -Name $nic.Name; Log "  Adapter RSC off" }
 if ((Get-NetAdapterLso -Name $nic.Name -ErrorAction SilentlyContinue).IPv4Enabled) { Disable-NetAdapterLso -Name $nic.Name; Log "  Adapter LSO off" }
 $p = @(Get-NetAdapterAdvancedProperty -Name $nic.Name -ErrorAction SilentlyContinue)
 $tag = $p | Where-Object { $_.RegistryKeyword -eq "*PriorityVLANTag" }
 if ($tag -and "$($tag.RegistryValue)" -ne "3") { try { Set-NetAdapterAdvancedProperty -Name $nic.Name -RegistryKeyword "*PriorityVLANTag" -RegistryValue 3; Log "  Priority & VLAN on" } catch { Log "  Turn on 'Priority & VLAN' in Device Manager" } }
 $eee = $p | Where-Object { $_.DisplayName -match "Energy.Efficient|Green Ethernet" } | Select-Object -First 1
 if ($eee -and $eee.DisplayValue -notmatch "Disabled|Off") { try { Set-NetAdapterAdvancedProperty -Name $nic.Name -DisplayName $eee.DisplayName -DisplayValue "Disabled"; Log "  $($eee.DisplayName) off" } catch { } }
 $jp = $p | Where-Object { $_.RegistryKeyword -eq "*JumboPacket" }
 if ($jp -and ("$($jp.RegistryValue)" -as [int]) -lt 1522) {
  $valid = @($jp.ValidRegistryValues | ForEach-Object { $_ -as [int] } | Where-Object { $_ })
  $target = if (-not $valid -or $valid -contains 9014) { 9014 } else { ($valid | Measure-Object -Maximum).Maximum }
  try { Set-NetAdapterAdvancedProperty -Name $nic.Name -RegistryKeyword "*JumboPacket" -RegistryValue $target; Log "  Jumbo Packet $target (room for VLAN tags; networks still use 1500)" } catch { Log "  Set Jumbo Packet to its largest value in Device Manager" }
 }

 # One Hyper-V adapter per network
 $want = @($s.networks | ForEach-Object { Get-HvName $_ })
 Get-VMNetworkAdapter -ManagementOS -SwitchName $SwitchName | Where-Object { $_.Name -notin $want } | ForEach-Object { Remove-VMNetworkAdapter -ManagementOS -Name $_.Name; Log "  Removed $($_.Name)" }
 if ([int]0 -notin @($s.networks | ForEach-Object { [int]$_.vlan })) { $want += $SwitchName }
 foreach ($hv in @($want | Select-Object -Unique)) {
  if (-not (Get-VMNetworkAdapter -ManagementOS -Name $hv -ErrorAction SilentlyContinue)) { Add-VMNetworkAdapter -ManagementOS -Name $hv -SwitchName $SwitchName; Log "  Added $hv" }
 }
 foreach ($net in $s.networks) {
  $hv = Get-HvName $net; $v = Get-VMNetworkAdapterVlan -ManagementOS -VMNetworkAdapterName $hv
  if ([int]$net.vlan -eq 0) { if ($v.OperationMode -ne "Untagged") { Set-VMNetworkAdapterVlan -ManagementOS -VMNetworkAdapterName $hv -Untagged } }
  elseif ($v.OperationMode -ne "Access" -or $v.AccessVlanId -ne [int]$net.vlan) { Set-VMNetworkAdapterVlan -ManagementOS -VMNetworkAdapterName $hv -Access -VlanId ([int]$net.vlan); Log "  $($net.label) -> VLAN $($net.vlan)" }
 }

 # IPs then names
 $items = @()
 foreach ($net in $s.networks) {
  $na = Get-HostAdapter (Get-HvName $net)
  if (-not $na) { Log "  Could not find the Windows adapter for $($net.label)"; continue }
  Set-StaticIp $na $net.ip $net.label
  Set-NetConnectionProfile -InterfaceIndex $na.ifIndex -NetworkCategory Private -ErrorAction SilentlyContinue
  $items += [pscustomobject]@{ Adapter = $na; Want = "$($net.name)".Trim(); Temp = $null }
 }
 if ([int]0 -notin @($s.networks | ForEach-Object { [int]$_.vlan })) { $u = Get-HostAdapter $SwitchName; if ($u) { Set-StaticIp $u "" "Untagged" } }
 Set-Names $items
 return $true
}

# =====================================================================================
#  NORMAL MODE - the adapter behaves like a plain network adapter again
# =====================================================================================
function Invoke-Normal($s) {
 # The older Maluma repair task would rebuild the trunk - remove it
 if (Get-ScheduledTask -TaskName "Maluma VLANs" -ErrorAction SilentlyContinue) { Unregister-ScheduledTask -TaskName "Maluma VLANs" -Confirm:$false; Log "Removed old 'Maluma VLANs' task" }
 if ((Test-HyperV) -and (Get-VMSwitch -Name $SwitchName -ErrorAction SilentlyContinue)) {
  Log "Removing virtual switch (link drops a few seconds)"
  Remove-VMSwitch -Name $SwitchName -Force
 }
 $nic = if ($s) { Find-Adapter $s.adapterMac } else { $null }
 if (-not $nic) { Log "Adapter not plugged in - the switch is removed; settings will be restored next time."; return }
 $o = $s.original
 $p = @(Get-NetAdapterAdvancedProperty -Name $nic.Name -ErrorAction SilentlyContinue)
 $jp = $p | Where-Object { $_.RegistryKeyword -eq "*JumboPacket" }
 if ($jp) {
  # Back to the original value - unless that was already a jumbo value (left by an older setup), then the standard size
  $orig = if ($o -and $o.props) { $o.props."*JumboPacket" -as [int] } else { $null }
  $back = if ($orig -and $orig -lt 1522) { $orig } else { (@($jp.ValidRegistryValues | ForEach-Object { $_ -as [int] } | Where-Object { $_ }) | Measure-Object -Minimum).Minimum }
  if ($back -and "$($jp.RegistryValue)" -ne "$back") { try { Set-NetAdapterAdvancedProperty -Name $nic.Name -RegistryKeyword "*JumboPacket" -RegistryValue $back; Log "  Jumbo Packet back to $back" } catch { } }
 }
 if ($o -and $o.eeeName) { try { Set-NetAdapterAdvancedProperty -Name $nic.Name -DisplayName $o.eeeName -DisplayValue $o.eeeValue -ErrorAction Stop } catch { } }
 if (-not $o -or $o.rsc) { Enable-NetAdapterRsc -Name $nic.Name -ErrorAction SilentlyContinue }
 if (-not $o -or $o.lso) { Enable-NetAdapterLso -Name $nic.Name -ErrorAction SilentlyContinue }
 for ($i = 0; $i -lt 20 -and -not (Get-NetAdapter -Name $nic.Name -ErrorAction SilentlyContinue); $i++) { Start-Sleep 1 }
 Enable-NetAdapterBinding -Name $nic.Name -ComponentID ms_tcpip -ErrorAction SilentlyContinue
 Remove-NetIPAddress -InterfaceAlias $nic.Name -AddressFamily IPv4 -Confirm:$false -ErrorAction SilentlyContinue
 Remove-NetRoute -InterfaceAlias $nic.Name -AddressFamily IPv4 -Confirm:$false -ErrorAction SilentlyContinue
 Set-NetIPInterface -InterfaceAlias $nic.Name -AddressFamily IPv4 -Dhcp Enabled -ErrorAction SilentlyContinue
 Set-DnsClientServerAddress -InterfaceAlias $nic.Name -ResetServerAddresses -ErrorAction SilentlyContinue
 Log "$($nic.Name) is a normal adapter again (DHCP). Auto-repair is paused until you choose Trunk mode."
}

# =====================================================================================
#  AUTO-REPAIR TASK
# =====================================================================================
function Set-RepairTask($on) {
 if (-not $on) { if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) { Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false; Log "Auto-repair removed" }; return }
 if ($PSCommandPath -and $PSCommandPath -ne $TaskCopy) { Copy-Item $PSCommandPath $TaskCopy -Force }
 $act = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$TaskCopy`" -Repair"
 $t1 = New-ScheduledTaskTrigger -AtStartup; $t1.Delay = "PT20S"
 $cls = Get-CimClass -ClassName MSFT_TaskEventTrigger -Namespace Root/Microsoft/Windows/TaskScheduler
 $t2 = New-CimInstance -CimClass $cls -ClientOnly
 $t2.Subscription = '<QueryList><Query Id="0" Path="Microsoft-Windows-NetworkProfile/Operational"><Select Path="Microsoft-Windows-NetworkProfile/Operational">*[System[(EventID=10000)]]</Select></Query></QueryList>'
 $t2.Enabled = $true
 $t3 = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 2) -RepetitionDuration (New-TimeSpan -Days 3650)
 $pr = New-ScheduledTaskPrincipal -UserId "SYSTEM" -LogonType ServiceAccount -RunLevel Highest
 $st = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 5)
 Register-ScheduledTask -TaskName $TaskName -Action $act -Trigger @($t1, $t2, $t3) -Principal $pr -Settings $st -Force | Out-Null
 Log "Auto-repair on (startup, reconnect, every 2 minutes - only while in Trunk mode)"
}

# One run at a time (lock file shared by the window and the repair task)
function Lock-Run { try { return [IO.File]::Open("$DataDir\run.lock", "OpenOrCreate", "ReadWrite", "None") } catch { return $null } }

# =====================================================================================
#  EXPORT - standalone Windows and Mac scripts for one person, with the show built in
# =====================================================================================
function Export-Scripts($show, $personName, $networks, $outRoot) {
 $embed = [ordered]@{ show = $show.show; switch = $show.switch; person = $personName; networks = @($networks); notes = @($show.notes) } | ConvertTo-Json -Depth 5 -Compress
 $folder = Join-Path $outRoot (("{0} - {1}" -f $show.show, $personName) -replace '[\\/:*?"<>|]', '_')
 New-Item -ItemType Directory -Path "$folder\windows", "$folder\mac" -Force | Out-Null
 $readme = "Trunk Tool - $($show.show) - $personName`r`n`r`nWindows: double-click windows\TrunkTool.bat`r`nMac: double-click mac/TrunkTool.command (first time: right-click > Open)`r`n`r`n" + (($networks | ForEach-Object { "{0,-12} VLAN {1,-4} {2,-24} {3}" -f $_.label, $(if ($_.vlan) { $_.vlan } else { "-" }), $_.name, $(if ($_.ip) { "$($_.ip)/24" } else { "no IP" }) }) -join "`r`n") + "`r`n`r`n" + ($show.notes -join "`r`n")
 Set-Content "$folder\README.txt" $readme
 $win = Get-Content $PSCommandPath -Raw
 $q = [char]39
 $line = '$Embedded = ' + $q + ($embed -replace $q, ($q + $q)) + $q + '   # EMBEDDED-SHOW'
 $win = [regex]::Replace($win, '(?m)^\$Embedded = .*$', { param($m) $line })
 Set-Content "$folder\windows\TrunkTool.ps1" $win -Encoding UTF8
 foreach ($b in "TrunkTool.bat", "Trunk_Mode.bat", "Normal_Mode.bat") { if (Test-Path (Join-Path $ToolDir $b)) { Copy-Item (Join-Path $ToolDir $b) "$folder\windows\" -Force } }
 $macDir = Join-Path (Split-Path $ToolDir) "mac"
 if (-not (Test-Path "$macDir\TrunkTool.js")) { Log "Mac files not found next to this tool - only the Windows script was exported."; return $folder }
 $js = Get-Content "$macDir\TrunkTool.js" -Raw
 $jsLine = 'var EMBEDDED = ' + $embed + ';   // EMBEDDED-SHOW'
 $js = [regex]::Replace($js, '(?m)^var EMBEDDED = .*$', { param($m) $jsLine })
 [IO.File]::WriteAllText("$folder\mac\TrunkTool.js", ($js -replace "`r`n", "`n"))
 foreach ($f in "TrunkTool.command", "Build_Mac_App.command") { if (Test-Path "$macDir\$f") { [IO.File]::WriteAllText("$folder\mac\$f", ((Get-Content "$macDir\$f" -Raw) -replace "`r`n", "`n")) } }
 return $folder
}

# =====================================================================================
#  NO-WINDOW MODES
# =====================================================================================
if ($Repair -or $Mode) {
 $lock = Lock-Run; if (-not $lock) { exit }
 try {
  $s = Load-Settings
  if (-not $s) { Log "No settings yet - open Trunk Tool first."; exit }
  if ($Repair) { if ($s.mode -eq "Trunk") { [void](Invoke-Trunk $s) }; exit }
  $s.mode = $Mode; Save-Settings $s
  if ($Mode -eq "Trunk") { [void](Invoke-Trunk $s) } else { Invoke-Normal $s }
 } finally { $lock.Close() }
 if ($Mode) { Read-Host "`nPress Enter to close" | Out-Null }
 exit
}

# =====================================================================================
#  WINDOW
# =====================================================================================
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()
$saved = Load-Settings
$emb = if ($Embedded) { $Embedded | ConvertFrom-Json } else { $null }

$f = New-Object System.Windows.Forms.Form
$f.Text = "Trunk Tool - $env:COMPUTERNAME"; $f.Size = New-Object System.Drawing.Size(900, 720); $f.StartPosition = "CenterScreen"
$f.Font = New-Object System.Drawing.Font("Segoe UI", 10); $f.MinimumSize = $f.Size
function New-Ctl($type, $text, $x, $y, $w, $h) { $c = New-Object "System.Windows.Forms.$type"; if ($text) { $c.Text = $text }; $c.Location = New-Object System.Drawing.Point($x, $y); $c.Size = New-Object System.Drawing.Size($w, $h); $f.Controls.Add($c); $c }

$lblMode = New-Ctl Label "" 12 10 860 26; $lblMode.Font = New-Object System.Drawing.Font("Segoe UI", 11, [System.Drawing.FontStyle]::Bold)

[void](New-Ctl Label "Show" 12 46 80 24)
$cbShow = New-Ctl ComboBox "" 100 43 520 28; $cbShow.DropDownStyle = "DropDownList"
$btnOpen = New-Ctl Button "Open show file..." 630 42 150 30
[void](New-Ctl Label "Person" 12 82 80 24)
$cbPerson = New-Ctl ComboBox "" 100 79 520 28; $cbPerson.DropDownStyle = "DropDownList"
[void](New-Ctl Label "Adapter" 12 118 80 24)
$cbAdapter = New-Ctl ComboBox "" 100 115 680 28; $cbAdapter.DropDownStyle = "DropDownList"
$btnRefresh = New-Ctl Button "Refresh" 790 114 85 30

$lblGrid = New-Ctl Label "Click any cell to edit. Names show in Control Panel > Network Connections. Mask is always 255.255.255.0. Leave IP empty for no IP; Name '-' = don't rename. VLAN 0 = untagged." 12 152 865 40
$grid = New-Ctl DataGridView "" 12 194 760 250
$grid.AllowUserToAddRows = $false; $grid.RowHeadersVisible = $false; $grid.AutoSizeColumnsMode = "Fill"; $grid.EditMode = "EditOnEnter"
foreach ($c in @(@("Network", 110), @("VLAN", 55), @("Name", 220), @("IP", 130))) { $col = New-Object System.Windows.Forms.DataGridViewTextBoxColumn; $col.HeaderText = $c[0]; $col.Name = $c[0]; $col.FillWeight = $c[1]; [void]$grid.Columns.Add($col) }
$btnAdd = New-Ctl Button "Add VLAN" 782 194 95 32
$btnDel = New-Ctl Button "Remove" 782 232 95 32
$btnSaveShow = New-Ctl Button "Save show..." 782 270 95 32

$chkRepair = New-Ctl CheckBox "Auto-repair in Trunk mode (after restart or replug)" 12 452 500 26
$chkRepair.Checked = if ($saved -and $null -ne $saved.autoRepair) { [bool]$saved.autoRepair } else { $true }

$btnNormal = New-Ctl Button "Normal mode (internet)" 12 486 230 44
$btnExport = New-Ctl Button "Export scripts..." 420 486 160 44
$btnTrunk  = New-Ctl Button "Trunk mode (apply)" 645 486 230 44
$btnTrunk.BackColor = [System.Drawing.Color]::FromArgb(16, 185, 129); $btnTrunk.ForeColor = [System.Drawing.Color]::White
$btnNormal.BackColor = [System.Drawing.Color]::FromArgb(59, 130, 246); $btnNormal.ForeColor = [System.Drawing.Color]::White

$log = New-Ctl TextBox "" 12 540 865 130; $log.Multiline = $true; $log.ScrollBars = "Vertical"; $log.ReadOnly = $true; $log.Font = New-Object System.Drawing.Font("Consolas", 9)
$script:LogBox = $log
$f.Add_Resize({ $log.Height = $f.ClientSize.Height - 550 })

# ---------- data ----------
$script:shows = @(); $script:show = $null; $script:adapters = @()
function Update-ModeLabel {
 $s = Load-Settings
 $sw = if (Test-HyperV) { Get-VMSwitch -Name $SwitchName -ErrorAction SilentlyContinue } else { $null }
 if ($sw -and $s -and $s.mode -eq "Trunk") { $lblMode.Text = "Mode: TRUNK on $($sw.NetAdapterInterfaceDescription)  ($($s.show) - $($s.person))"; $lblMode.ForeColor = [System.Drawing.Color]::SeaGreen }
 elseif ($sw) { $lblMode.Text = "Mode: virtual switch present on $($sw.NetAdapterInterfaceDescription) (not managed by Trunk Tool settings)"; $lblMode.ForeColor = [System.Drawing.Color]::DarkOrange }
 else { $lblMode.Text = "Mode: NORMAL - no trunk. Adapters work as plain network adapters."; $lblMode.ForeColor = [System.Drawing.Color]::RoyalBlue }
}
function Fill-Grid($nets) { $grid.Rows.Clear(); foreach ($n in $nets) { [void]$grid.Rows.Add($n.label, "$($n.vlan)", $n.name, $n.ip) } }
function Fill-People {
 $cbPerson.Items.Clear()
 foreach ($p in @($script:show.people)) { [void]$cbPerson.Items.Add($p.name) }
 [void]$cbPerson.Items.Add("(custom)")
 $pick = $cbPerson.Items.Count - 1
 $wantName = if ($emb) { $emb.person } elseif ($saved -and $saved.show -eq $script:show.show) { $saved.person } else { $null }
 for ($i = 0; $i -lt $cbPerson.Items.Count; $i++) { if ($cbPerson.Items[$i] -eq $wantName) { $pick = $i } }
 $cbPerson.SelectedIndex = $pick
}
function Load-Show($obj) {
 $script:show = $obj; Fill-People
 if ($saved -and $saved.show -eq $obj.show -and $saved.person -eq $cbPerson.SelectedItem) { Fill-Grid $saved.networks }
}
$cbPerson.Add_SelectedIndexChanged({
 $p = @($script:show.people) | Where-Object { $_.name -eq $cbPerson.SelectedItem } | Select-Object -First 1
 if ($emb -and $cbPerson.SelectedItem -eq $emb.person) { Fill-Grid $emb.networks; return }
 Fill-Grid @($script:show.networks | ForEach-Object { [pscustomobject]@{ label = $_.label; vlan = $_.vlan; name = $_.name; ip = $(if ($p) { Get-PersonIp $_ $p } elseif ($_.ip) { $_.ip } else { "" }) } })
})
function Fill-Shows {
 $cbShow.Items.Clear(); $script:shows = @()
 if ($emb) { $o = [pscustomobject]@{ show = $emb.show; switch = $emb.switch; networks = $emb.networks; people = @([pscustomobject]@{ name = $emb.person; host = 0 }); notes = $emb.notes }; $script:shows += [pscustomobject]@{ Name = "$($emb.show) (built in)"; Obj = $o; Path = $null } }
 foreach ($sf in Get-ShowFiles) { $o = Read-Json $sf.FullName; if ($o) { $script:shows += [pscustomobject]@{ Name = "$($o.show)  ($($sf.Name))"; Obj = $o; Path = $sf.FullName } } }
 if ($saved -and $saved.showFile -and (Test-Path $saved.showFile) -and -not ($script:shows | Where-Object { $_.Path -eq $saved.showFile })) { $o = Read-Json $saved.showFile; $script:shows += [pscustomobject]@{ Name = "$($o.show)  ($(Split-Path $saved.showFile -Leaf))"; Obj = $o; Path = $saved.showFile } }
 if (-not $script:shows) { $o = [pscustomobject]@{ show = "New show"; networks = @([pscustomobject]@{ label = "CONTROL"; vlan = 0; name = "CONTROL"; subnet = "192.168.1.0/24" }); people = @(); notes = @() }; $script:shows += [pscustomobject]@{ Name = "New show"; Obj = $o; Path = $null } }
 foreach ($x in $script:shows) { [void]$cbShow.Items.Add($x.Name) }
 $pick = 0; for ($i = 0; $i -lt $script:shows.Count; $i++) { if ($saved -and $script:shows[$i].Obj.show -eq $saved.show) { $pick = $i } }
 $cbShow.SelectedIndex = $pick
}
$cbShow.Add_SelectedIndexChanged({ Load-Show $script:shows[$cbShow.SelectedIndex].Obj })
function Fill-Adapters {
 $cbAdapter.Items.Clear()
 $script:adapters = @(Get-WiredAdapters | Sort-Object @{ e = { $_.Status -eq "Up" }; Descending = $true }, Name)
 $sw = if (Test-HyperV) { Get-VMSwitch -Name $SwitchName -ErrorAction SilentlyContinue } else { $null }
 foreach ($a in $script:adapters) { [void]$cbAdapter.Items.Add("$($a.InterfaceDescription)  |  $($a.Status) $(if ($a.Status -eq 'Up') { $a.LinkSpeed })  |  $($a.MacAddress)$(if ($sw -and "$($sw.NetAdapterInterfaceDescription)".Trim() -eq $a.InterfaceDescription) { '  |  trunk' })") }
 $pick = 0; for ($i = 0; $i -lt $script:adapters.Count; $i++) { if ($saved -and $script:adapters[$i].MacAddress -eq $saved.adapterMac) { $pick = $i } }
 if ($cbAdapter.Items.Count) { $cbAdapter.SelectedIndex = $pick }
}
$btnRefresh.Add_Click({ Fill-Adapters; Update-ModeLabel })

# ---------- read and check the grid ----------
function Read-Grid {
 $grid.EndEdit(); $nets = @(); $vl = @(); $nm = @(); $ips = @()
 foreach ($r in $grid.Rows) {
  $lab = "$($r.Cells['Network'].Value)".Trim(); $v = "$($r.Cells['VLAN'].Value)".Trim(); $n = "$($r.Cells['Name'].Value)".Trim(); $ip = "$($r.Cells['IP'].Value)".Trim()
  if (-not $lab) { $lab = "VLAN $v" }
  if ($v -notmatch '^\d+$' -or [int]$v -gt 4094) { throw "VLAN for '$lab' must be a number from 0 to 4094." }
  if ($vl -contains [int]$v) { throw "VLAN $v is listed twice." }
  if (-not $n) { throw "Enter a name for '$lab' (or - to leave it alone)." }
  if ($n -ne "-" -and $nm -contains $n) { throw "The name '$n' is used twice." }
  if ($ip) {
   if (-not ($ip -match '^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$' -and -not (1..4 | Where-Object { [int]$matches[$_] -gt 255 }))) { throw "'$ip' is not a valid IP for '$lab'." }
   if ($ips -contains $ip) { throw "The IP $ip is used twice." }
   $ips += $ip
  }
  $vl += [int]$v; $nm += $n
  $nets += [pscustomobject]@{ label = $lab; vlan = [int]$v; name = $n; ip = $ip }
 }
 if (-not $nets) { throw "Add at least one network." }
 $nets
}
function Msg($t, $icon = "Information") { [void][System.Windows.Forms.MessageBox]::Show($t, "Trunk Tool", "OK", $icon) }

$btnAdd.Add_Click({ [void]$grid.Rows.Add("New", "", "", "") ; $grid.CurrentCell = $grid.Rows[$grid.Rows.Count - 1].Cells[0] })
$btnDel.Add_Click({ if ($grid.CurrentRow) { $grid.Rows.Remove($grid.CurrentRow) } })
$btnOpen.Add_Click({
 $d = New-Object System.Windows.Forms.OpenFileDialog; $d.Filter = "Show files (*.json)|*.json"
 if ($d.ShowDialog() -eq "OK") { $o = Read-Json $d.FileName; if (-not $o -or -not $o.networks) { Msg "That file is not a show file." "Warning"; return }
  $script:shows += [pscustomobject]@{ Name = "$($o.show)  ($(Split-Path $d.FileName -Leaf))"; Obj = $o; Path = $d.FileName }; [void]$cbShow.Items.Add($script:shows[-1].Name); $cbShow.SelectedIndex = $cbShow.Items.Count - 1 }
})
$btnSaveShow.Add_Click({
 try { $nets = Read-Grid } catch { Msg $_.Exception.Message "Warning"; return }
 $d = New-Object System.Windows.Forms.SaveFileDialog; $d.Filter = "Show files (*.json)|*.json"
 $cur = $script:shows[$cbShow.SelectedIndex]
 if ($cur.Path) { $d.InitialDirectory = Split-Path $cur.Path; $d.FileName = Split-Path $cur.Path -Leaf } else { $d.InitialDirectory = Join-Path (Split-Path $ToolDir) "shows"; $d.FileName = "new-show.json" }
 if ($d.ShowDialog() -ne "OK") { return }
 $o = $script:show
 $o.networks = @($nets | ForEach-Object { [pscustomobject]@{ label = $_.label; vlan = $_.vlan; subnet = $(if ($_.ip) { ($_.ip.Split('.')[0..2] -join '.') + ".0/24" } else { "" }); name = $_.name } })
 $o | ConvertTo-Json -Depth 6 | Set-Content $d.FileName -Encoding UTF8
 Log "Saved show file: $($d.FileName)  (IPs saved as subnets; each person's last number comes from 'people')"
})

function Get-Choice {
 try { $nets = Read-Grid } catch { Msg $_.Exception.Message "Warning"; return $null }
 if ($cbAdapter.SelectedIndex -lt 0) { Msg "Pick the network adapter first." "Warning"; return $null }
 $a = $script:adapters[$cbAdapter.SelectedIndex]
 $old = Load-Settings
 $s = [pscustomobject]@{ show = $script:show.show; showFile = $script:shows[$cbShow.SelectedIndex].Path; person = "$($cbPerson.SelectedItem)"; adapterMac = $a.MacAddress; adapterDescription = $a.InterfaceDescription; autoRepair = $chkRepair.Checked; mode = "Trunk"; networks = $nets }
 if ($old -and $old.original -and $old.original.mac -eq $a.MacAddress) { $s | Add-Member -NotePropertyName original -NotePropertyValue $old.original }
 $s
}
function Busy($on) { foreach ($b in $btnTrunk, $btnNormal, $btnExport) { $b.Enabled = -not $on }; $f.Cursor = if ($on) { "WaitCursor" } else { "Default" }; [System.Windows.Forms.Application]::DoEvents() }

$btnTrunk.Add_Click({
 $s = Get-Choice; if (-not $s) { return }
 if (-not (Test-HyperV)) { Msg "Hyper-V is not turned on.`n`nIn Administrator PowerShell run:`nEnable-WindowsOptionalFeature -Online -FeatureName Microsoft-Hyper-V -All`nthen restart." "Warning"; return }
 $lock = Lock-Run; if (-not $lock) { Msg "A repair is running - try again in a few seconds."; return }
 Busy $true; $log.Clear(); Log "=== Trunk mode: $($s.show) - $($s.person) ==="
 try {
  Save-Settings $s
  if (Invoke-Trunk (Load-Settings)) { Set-RepairTask $s.autoRepair; Log "Done." }
 } catch { Log "ERROR: $($_.Exception.Message)" } finally { $lock.Close(); Busy $false; Fill-Adapters; Update-ModeLabel }
})
$btnNormal.Add_Click({
 $s = Load-Settings
 if (-not $s) { $c = Get-Choice; if (-not $c) { return }; $s = $c }
 if ([System.Windows.Forms.MessageBox]::Show("Remove the trunk and make $($s.adapterDescription) a normal adapter (DHCP)?`n`nYour show settings are kept - click Trunk mode to bring the VLANs back.", "Trunk Tool", "YesNo", "Question") -ne "Yes") { return }
 $lock = Lock-Run; if (-not $lock) { Msg "A repair is running - try again in a few seconds."; return }
 Busy $true; $log.Clear(); Log "=== Normal mode ==="
 try { $s.mode = "Normal"; Save-Settings $s; Invoke-Normal $s; Log "Done." } catch { Log "ERROR: $($_.Exception.Message)" } finally { $lock.Close(); Busy $false; Fill-Adapters; Update-ModeLabel }
})
$btnExport.Add_Click({
 try { $nets = Read-Grid } catch { Msg $_.Exception.Message "Warning"; return }
 $d = New-Object System.Windows.Forms.FolderBrowserDialog; $d.Description = "Where should the scripts for '$($cbPerson.SelectedItem)' go?"
 $d.SelectedPath = Join-Path (Split-Path $ToolDir) "exports"; New-Item -ItemType Directory -Path $d.SelectedPath -Force | Out-Null
 if ($d.ShowDialog() -ne "OK") { return }
 try { $out = Export-Scripts $script:show "$($cbPerson.SelectedItem)" $nets $d.SelectedPath; Log "Exported Windows and Mac scripts to $out"; Start-Process explorer.exe $out }
 catch { Log "ERROR: $($_.Exception.Message)" }
})

Fill-Shows; Fill-Adapters; Update-ModeLabel
if (-not (Test-HyperV)) { Log "Hyper-V is not turned on - Trunk mode needs it (Windows Pro). Normal mode and Export still work." }
[void]$f.ShowDialog()
