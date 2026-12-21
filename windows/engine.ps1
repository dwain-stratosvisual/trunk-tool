<#
 =====================================================================================
  TRUNK TOOL - Windows engine (Hyper-V VLAN trunk for any wired adapter)
 =====================================================================================
  Used by "Trunk Tool.exe" for every action, by the auto-repair task, and by
  Trunk_Mode.bat / Normal_Mode.bat. Prints one line "@@RESULT {json}" for the app.

    engine.ps1 -Action Trunk     turn the trunk on with the last settings
    engine.ps1 -Action Normal    make the adapter a normal adapter again (internet)
    engine.ps1 -Action Repair    auto-repair task (only acts while the trunk is on)
 =====================================================================================
#>
param([string]$Action = "State", [string]$PayloadFile)

$ErrorActionPreference = "Continue"
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$Version    = "__VERSION__"; if ($Version -like "__*") { $Version = "dev" }
$SwitchName = "vlan_vswitch"
$DataDir    = "C:\ProgramData\TrunkTool"
$Settings   = "$DataDir\settings.json"
$LogFile    = "$DataDir\trunktool.log"
$TaskName   = "Trunk Tool repair"
$TaskCopy   = "$DataDir\engine.ps1"
$ShowsDir   = Join-Path ([Environment]::GetFolderPath("MyDocuments")) "Trunk Tool\Shows"
$Interactive = -not $PayloadFile -and $Action -in "Trunk", "Normal"
New-Item -ItemType Directory -Path $DataDir -Force | Out-Null

$script:Lines = New-Object System.Collections.Generic.List[string]
function Log($m) { $script:Lines.Add($m); Add-Content -Path $LogFile -Value "$(Get-Date -Format s)  $m"; if ($Interactive) { Write-Host $m } }
function Done($r) {
 if (-not $r.Contains("text")) { $r.text = ($script:Lines -join "`n") }
 if ($Interactive) { Read-Host "`nPress Enter to close" | Out-Null } else { Write-Output ("@@RESULT " + ($r | ConvertTo-Json -Depth 8 -Compress)) }
 exit
}
# Progress for the app's progress bar: "@@P <percent> <text>" (written straight to stdout so it arrives as it happens)
function Progress($pct, $text) { if ($Interactive) { Write-Host "[$pct%] $text" } elseif ($PayloadFile -and $PayloadFile -ne "none") { [Console]::Out.WriteLine("@@P $pct $text"); [Console]::Out.Flush() } }
function Fail($m) { Log $m; Done @{ ok = $false; error = $m } }
function Test-HyperV { [bool]((Get-Command Get-VMSwitch -ErrorAction SilentlyContinue) -and (Get-Service vmms -ErrorAction SilentlyContinue)) }
function Read-Json($p) { try { Get-Content $p -Raw -Encoding UTF8 -ErrorAction Stop | ConvertFrom-Json } catch { $null } }
function Load-Settings { $s = Read-Json $Settings; if ($s) { $s } else { [pscustomobject]@{} } }
function Save-Settings($s) { $s | ConvertTo-Json -Depth 8 | Set-Content -Path $Settings -Encoding UTF8 }
function Set-Prop($o, $n, $v) { $o | Add-Member -NotePropertyName $n -NotePropertyValue $v -Force }
function Safe-File($f) { $f = [IO.Path]::GetFileName("$f") -replace '[^A-Za-z0-9 ._-]', '-'; if (-not $f) { $f = "show" }; if ($f -notmatch '\.json$') { $f += ".json" }; $f }

$Payload = if ($PayloadFile -and (Test-Path $PayloadFile)) { Read-Json $PayloadFile } else { $null }
if ($PayloadFile) { Remove-Item $PayloadFile -Force -ErrorAction SilentlyContinue }

# =====================================================================================
#  SHOWS
# =====================================================================================
function Seed-Shows {
 New-Item -ItemType Directory -Path $ShowsDir -Force | Out-Null
 $bundled = @((Join-Path $PSScriptRoot "shows"), (Join-Path (Split-Path $PSScriptRoot) "shows"))
 Get-ChildItem $bundled -Filter *.json -ErrorAction SilentlyContinue | Where-Object { $_.Name -notlike "_*" -and -not (Test-Path (Join-Path $ShowsDir $_.Name)) } | ForEach-Object { Copy-Item $_.FullName $ShowsDir }
}
function Get-Shows {
 @(Get-ChildItem $ShowsDir -Filter *.json -ErrorAction SilentlyContinue | Where-Object { $_.Name -notlike "_*" } | Sort-Object Name | ForEach-Object {
  $o = Read-Json $_.FullName; if ($o -and $o.networks) { [pscustomobject]@{ file = $_.Name; obj = $o } } })
}

# =====================================================================================
#  ADAPTERS
# =====================================================================================
function Get-Wired { @(Get-NetAdapter -Physical -ErrorAction SilentlyContinue | Where-Object { $_.PhysicalMediaType -notmatch "802\.11|Wireless" -and $_.InterfaceDescription -notmatch "Wi-?Fi|Wireless|Bluetooth" }) }
function Get-AdapterList {
 @(Get-Wired | Sort-Object @{ e = { $_.Status -eq "Up" }; Descending = $true }, Name | ForEach-Object {
  [pscustomobject]@{ dev = $_.MacAddress; port = $_.InterfaceDescription; portName = $_.Name; up = ($_.Status -eq "Up"); speed = $(if ($_.Status -eq "Up") { $_.LinkSpeed } else { "" }) } })
}
function Find-Adapter($mac) {
 for ($i = 0; $i -lt 20; $i++) { $n = Get-NetAdapter -Physical -ErrorAction SilentlyContinue | Where-Object { $_.MacAddress -eq $mac } | Select-Object -First 1; if ($n) { return $n }; Start-Sleep 1 }
 $null
}
# Jumbo: MTU for a network = the switch's largest frame minus the Ethernet header (14) and the VLAN tag (4); a Hyper-V adapter tops out at 9000
function Get-NetMtu($s, $net) {
 $pf = $s.perf
 if (-not $pf -or -not $pf.jumbo) { return 1500 }
 $labels = @($pf.nets | ForEach-Object { "$_".Trim().ToLower() })
 if ("$($net.label)".Trim().ToLower() -notin $labels) { return 1500 }
 $frame = [int]$pf.frame; if ($frame -lt 1518 -or $frame -gt 16128) { $frame = 9014 }
 [Math]::Max(1500, [Math]::Min(9000, $frame - 14 - $(if ([int]$net.vlan -gt 0) { 4 } else { 0 })))
}
function Test-Fast($s) { -not ($s.perf -and $s.perf.fast -eq $false) }
function Get-HvName($net) { if ([int]$net.vlan -eq 0) { $SwitchName } else { "VLAN_$($net.vlan)" } }
function Get-HostAdapter($hv) {
 $va = Get-VMNetworkAdapter -ManagementOS -Name $hv -ErrorAction SilentlyContinue | Select-Object -First 1
 if (-not $va) { return $null }
 for ($i = 0; $i -lt 15; $i++) { $na = Get-NetAdapter -ErrorAction SilentlyContinue | Where-Object { $_.DeviceID -eq $va.DeviceId } | Select-Object -First 1; if ($na) { return $na }; Start-Sleep 1 }
 $null
}

# Static IP /24, no gateway. netsh stores it like Control Panel does, so it shows in IPv4 Properties.
function Set-StaticIp($na, $ip, $label) {
 if (-not $ip) {
  $b = Get-NetAdapterBinding -Name $na.Name -ComponentID ms_tcpip -ErrorAction SilentlyContinue
  if ($b -and $b.Enabled) { Disable-NetAdapterBinding -Name $na.Name -ComponentID ms_tcpip; Log "  $label - no IP" }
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
# Remember the adapter's own settings before the trunk changes them, so Normal mode can put them back
function Save-Original($s, $nic) {
 if ($s.original -and $s.original.mac -eq $nic.MacAddress) { return }
 $p = @(Get-NetAdapterAdvancedProperty -Name $nic.Name -ErrorAction SilentlyContinue)
 $o = [ordered]@{ mac = $nic.MacAddress; jumbo = ""; eeeName = ""; eeeValue = "" }
 $x = $p | Where-Object { $_.RegistryKeyword -eq "*JumboPacket" }; if ($x) { $o.jumbo = "$($x.RegistryValue)" }
 $e = $p | Where-Object { $_.DisplayName -match "Energy.Efficient|Green Ethernet" } | Select-Object -First 1
 if ($e) { $o.eeeName = $e.DisplayName; $o.eeeValue = $e.DisplayValue }
 $o.rsc = [bool](Get-NetAdapterRsc -Name $nic.Name -ErrorAction SilentlyContinue).IPv4Enabled
 $o.lso = [bool](Get-NetAdapterLso -Name $nic.Name -ErrorAction SilentlyContinue).IPv4Enabled
 Set-Prop $s "original" ([pscustomobject]$o); Save-Settings $s
}
function Remove-OldTask { if (Get-ScheduledTask -TaskName "Maluma VLANs" -ErrorAction SilentlyContinue) { Unregister-ScheduledTask -TaskName "Maluma VLANs" -Confirm:$false; Log "Removed the old 'Maluma VLANs' task" } }

# =====================================================================================
#  TRUNK ON
# =====================================================================================
function Invoke-Trunk($s) {
 Progress 3 "Checking Hyper-V"
 if (-not (Test-HyperV)) { Log "Hyper-V is not turned on. In PowerShell (Administrator) run:  Enable-WindowsOptionalFeature -Online -FeatureName Microsoft-Hyper-V -All  then restart."; return "Hyper-V is not turned on (needs Windows Pro) - see Activity" }
 Remove-OldTask
 Progress 8 "Finding the adapter"
 $nic = Find-Adapter $s.adapter
 if (-not $nic) { return "The adapter is not plugged in." }
 Save-Original $s $nic
 Progress 15 "Setting up the virtual switch"
 $sw = Get-VMSwitch -Name $SwitchName -ErrorAction SilentlyContinue
 if (-not $sw) { Log "Creating the virtual switch on $($nic.InterfaceDescription)"; New-VMSwitch -Name $SwitchName -NetAdapterName $nic.Name -AllowManagementOS $true | Out-Null }
 elseif ("$($sw.NetAdapterInterfaceDescription)".Trim() -ne $nic.InterfaceDescription) { Log "Moving the virtual switch to $($nic.InterfaceDescription)"; Set-VMSwitch -Name $SwitchName -NetAdapterName $nic.Name -AllowManagementOS $true }

 # Adapter settings VLAN trunks need
 Progress 35 "Tuning $($nic.Name) for VLANs"
 $fast = Test-Fast $s; $restart = $false
 if ($fast) {   # fast file copies: offloads on and the biggest buffers, so one CPU core handles more of the trunk
  if (-not (Get-VMSwitch -Name $SwitchName).SoftwareRscEnabled) { try { Set-VMSwitch -Name $SwitchName -EnableSoftwareRsc $true -ErrorAction Stop; Log "  Software RSC on" } catch { } }
  if (-not (Get-NetAdapterRsc -Name $nic.Name -ErrorAction SilentlyContinue).IPv4Enabled) { Enable-NetAdapterRsc -Name $nic.Name -NoRestart -ErrorAction SilentlyContinue; $restart = $true }
  if (-not (Get-NetAdapterLso -Name $nic.Name -ErrorAction SilentlyContinue).IPv4Enabled) { Enable-NetAdapterLso -Name $nic.Name -NoRestart -ErrorAction SilentlyContinue; $restart = $true }
  foreach ($k in "*ReceiveBuffers", "*TransmitBuffers") {
   $b = Get-NetAdapterAdvancedProperty -Name $nic.Name -RegistryKeyword $k -ErrorAction SilentlyContinue
   if ($b -and $b.NumericParameterMaxValue -and "$($b.RegistryValue)" -ne "$($b.NumericParameterMaxValue)") {
    try { Set-NetAdapterAdvancedProperty -Name $nic.Name -RegistryKeyword $k -RegistryValue $b.NumericParameterMaxValue -NoRestart; $restart = $true; Log "  $($b.DisplayName) $($b.NumericParameterMaxValue)" } catch { }
   }
  }
 } else {
  if ((Get-VMSwitch -Name $SwitchName).SoftwareRscEnabled) { Set-VMSwitch -Name $SwitchName -EnableSoftwareRsc $false }
  if ((Get-NetAdapterRsc -Name $nic.Name -ErrorAction SilentlyContinue).IPv4Enabled) { Disable-NetAdapterRsc -Name $nic.Name }
  if ((Get-NetAdapterLso -Name $nic.Name -ErrorAction SilentlyContinue).IPv4Enabled) { Disable-NetAdapterLso -Name $nic.Name }
 }
 $p = @(Get-NetAdapterAdvancedProperty -Name $nic.Name -ErrorAction SilentlyContinue)
 $tag = $p | Where-Object { $_.RegistryKeyword -eq "*PriorityVLANTag" }
 if ($tag -and "$($tag.RegistryValue)" -ne "3") { try { Set-NetAdapterAdvancedProperty -Name $nic.Name -RegistryKeyword "*PriorityVLANTag" -RegistryValue 3 } catch { Log "  Turn on 'Priority & VLAN' in Device Manager" } }
 $eee = $p | Where-Object { $_.DisplayName -match "Energy.Efficient|Green Ethernet" } | Select-Object -First 1
 if ($eee -and $eee.DisplayValue -notmatch "Disabled|Off") { try { Set-NetAdapterAdvancedProperty -Name $nic.Name -DisplayName $eee.DisplayName -DisplayValue "Disabled" } catch { } }
 $jp = $p | Where-Object { $_.RegistryKeyword -eq "*JumboPacket" }
 $needFrame = 1522; if ($s.perf -and $s.perf.jumbo) { $needFrame = [Math]::Max(1522, [int]$s.perf.frame) }
 if ($jp -and ("$($jp.RegistryValue)" -as [int]) -lt $needFrame) {
  $valid = @($jp.ValidRegistryValues | ForEach-Object { $_ -as [int] } | Where-Object { $_ })
  $target = if (-not $valid) { [Math]::Max(9014, $needFrame) } elseif ($needFrame -le 9014 -and $valid -contains 9014) { 9014 } else { ($valid | Measure-Object -Maximum).Maximum }
  try { Set-NetAdapterAdvancedProperty -Name $nic.Name -RegistryKeyword "*JumboPacket" -RegistryValue $target; Log "  Jumbo Packet $target (room for VLAN tags)" } catch { Log "  Set Jumbo Packet to its largest value in Device Manager" }
 }

 if ($restart) { Log "  Restarting $($nic.Name) for the new settings"; Restart-NetAdapter -Name $nic.Name -ErrorAction SilentlyContinue; Start-Sleep 4 }

 # One Hyper-V adapter per network
 Progress 45 "Creating the network adapters"
 $nets = @($s.networks)
 $want = @($nets | ForEach-Object { Get-HvName $_ }) + $SwitchName | Select-Object -Unique
 Get-VMNetworkAdapter -ManagementOS -SwitchName $SwitchName | Where-Object { $_.Name -notin $want } | ForEach-Object { Remove-VMNetworkAdapter -ManagementOS -Name $_.Name }
 foreach ($hv in $want) { if (-not (Get-VMNetworkAdapter -ManagementOS -Name $hv -ErrorAction SilentlyContinue)) { Add-VMNetworkAdapter -ManagementOS -Name $hv -SwitchName $SwitchName } }
 foreach ($net in $nets) {
  $hv = Get-HvName $net; $v = Get-VMNetworkAdapterVlan -ManagementOS -VMNetworkAdapterName $hv
  if ([int]$net.vlan -eq 0) { if ($v.OperationMode -ne "Untagged") { Set-VMNetworkAdapterVlan -ManagementOS -VMNetworkAdapterName $hv -Untagged } }
  elseif ($v.OperationMode -ne "Access" -or $v.AccessVlanId -ne [int]$net.vlan) { Set-VMNetworkAdapterVlan -ManagementOS -VMNetworkAdapterName $hv -Access -VlanId ([int]$net.vlan) }
 }
 $items = @(); $k = 0
 foreach ($net in $nets) {
  $k++; Progress ([int](55 + 30 * $k / [Math]::Max(1, $nets.Count))) "$(if ([int]$net.vlan) { "VLAN $($net.vlan)" } else { "Untagged" }) $($net.label) - $(if ($net.ip) { $net.ip } else { "no IP" })"
  $na = Get-HostAdapter (Get-HvName $net)
  if (-not $na) { Log "  Could not find the Windows adapter for $($net.label)"; continue }
  Set-StaticIp $na $net.ip $net.label
  $mtu = Get-NetMtu $s $net
  $vj = Get-NetAdapterAdvancedProperty -Name $na.Name -RegistryKeyword "*JumboPacket" -ErrorAction SilentlyContinue
  $want = if ($mtu -gt 1500) { 9014 } else { 1514 }
  if ($vj -and ("$($vj.RegistryValue)" -as [int]) -ne $want) { try { Set-NetAdapterAdvancedProperty -Name $na.Name -RegistryKeyword "*JumboPacket" -RegistryValue $want; Start-Sleep 2 } catch { } }
  $ipi = Get-NetIPInterface -InterfaceIndex $na.ifIndex -AddressFamily IPv4 -ErrorAction SilentlyContinue
  if ($ipi -and $ipi.NlMtu -ne $mtu) { try { Set-NetIPInterface -InterfaceIndex $na.ifIndex -AddressFamily IPv4 -NlMtuBytes $mtu -ErrorAction Stop } catch { Log "  Could not set MTU $mtu on $($net.label)" } }
  if ($mtu -gt 1500) { Log "  $($net.label) jumbo - MTU $mtu" }
  if ($fast) { try { Set-VMNetworkAdapter -ManagementOS -Name (Get-HvName $net) -VrssEnabled $true -ErrorAction Stop } catch { } }
  Set-NetConnectionProfile -InterfaceIndex $na.ifIndex -NetworkCategory Private -ErrorAction SilentlyContinue
  $items += [pscustomobject]@{ Adapter = $na; Want = "$($net.name)".Trim(); Temp = $null }
 }
 if (0 -notin @($nets | ForEach-Object { [int]$_.vlan })) { $u = Get-HostAdapter $SwitchName; if ($u) { Set-StaticIp $u "" "Untagged" } }
 Progress 88 "Naming the adapters"
 Set-Names $items
 Progress 95 "Turning on auto-repair"
 Set-RepairTask
 Progress 100 "Trunk is on"
 Log "Trunk is on."
 return $null
}

# =====================================================================================
#  TRUNK OFF - the adapter behaves like a plain network adapter again
# =====================================================================================
function Invoke-Normal($s) {
 Remove-OldTask
 Progress 10 "Removing the virtual switch"
 if ((Test-HyperV) -and (Get-VMSwitch -Name $SwitchName -ErrorAction SilentlyContinue)) { Log "Removing the virtual switch"; Remove-VMSwitch -Name $SwitchName -Force }
 $nic = if ($s.adapter) { Find-Adapter $s.adapter } else { $null }
 if (-not $nic) { Log "The adapter is not plugged in - its own settings are restored next time."; return $null }
 Progress 45 "Restoring $($nic.Name)'s own settings"
 $o = $s.original
 $jp = Get-NetAdapterAdvancedProperty -Name $nic.Name -RegistryKeyword "*JumboPacket" -ErrorAction SilentlyContinue
 if ($jp) {
  $orig = if ($o) { $o.jumbo -as [int] } else { $null }
  $back = if ($orig -and $orig -lt 1522) { $orig } else { (@($jp.ValidRegistryValues | ForEach-Object { $_ -as [int] } | Where-Object { $_ }) | Measure-Object -Minimum).Minimum }
  if ($back -and "$($jp.RegistryValue)" -ne "$back") { try { Set-NetAdapterAdvancedProperty -Name $nic.Name -RegistryKeyword "*JumboPacket" -RegistryValue $back } catch { } }
 }
 if ($o -and $o.eeeName) { try { Set-NetAdapterAdvancedProperty -Name $nic.Name -DisplayName $o.eeeName -DisplayValue $o.eeeValue -ErrorAction Stop } catch { } }
 if (-not $o -or $o.rsc) { Enable-NetAdapterRsc -Name $nic.Name -ErrorAction SilentlyContinue }
 if (-not $o -or $o.lso) { Enable-NetAdapterLso -Name $nic.Name -ErrorAction SilentlyContinue }
 Progress 75 "Waiting for the adapter"
 Start-Sleep 3
 Progress 88 "Switching to DHCP"
 Enable-NetAdapterBinding -Name $nic.Name -ComponentID ms_tcpip -ErrorAction SilentlyContinue
 Remove-NetIPAddress -InterfaceAlias $nic.Name -AddressFamily IPv4 -Confirm:$false -ErrorAction SilentlyContinue
 Remove-NetRoute -InterfaceAlias $nic.Name -AddressFamily IPv4 -Confirm:$false -ErrorAction SilentlyContinue
 Set-NetIPInterface -InterfaceAlias $nic.Name -AddressFamily IPv4 -Dhcp Enabled -ErrorAction SilentlyContinue
 Set-DnsClientServerAddress -InterfaceAlias $nic.Name -ResetServerAddresses -ErrorAction SilentlyContinue
 Progress 100 "Back to a normal adapter"
 Log "$($nic.Name) is a normal adapter again (DHCP)."
 return $null
}

# =====================================================================================
#  AUTO-REPAIR TASK (startup, reconnect, every 2 min - does nothing while the trunk is off)
# =====================================================================================
function Set-RepairTask {
 if ($PSCommandPath -ne $TaskCopy) { Copy-Item $PSCommandPath $TaskCopy -Force }
 if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) { return }
 $act = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$TaskCopy`" -Action Repair -PayloadFile none"
 $t1 = New-ScheduledTaskTrigger -AtStartup; $t1.Delay = "PT20S"
 $cls = Get-CimClass -ClassName MSFT_TaskEventTrigger -Namespace Root/Microsoft/Windows/TaskScheduler
 $t2 = New-CimInstance -CimClass $cls -ClientOnly
 $t2.Subscription = '<QueryList><Query Id="0" Path="Microsoft-Windows-NetworkProfile/Operational"><Select Path="Microsoft-Windows-NetworkProfile/Operational">*[System[(EventID=10000)]]</Select></Query></QueryList>'
 $t2.Enabled = $true
 $t3 = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 2) -RepetitionDuration (New-TimeSpan -Days 3650)
 $pr = New-ScheduledTaskPrincipal -UserId "SYSTEM" -LogonType ServiceAccount -RunLevel Highest
 $st = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 5)
 Register-ScheduledTask -TaskName $TaskName -Action $act -Trigger @($t1, $t2, $t3) -Principal $pr -Settings $st -Force | Out-Null
 Log "Auto-repair is on (rebuilds the trunk after a restart or replug)."
}

function Get-Status($s) {
 if (-not $s.adapter) { return "Pick an adapter first." }
 $nic = Get-NetAdapter -Physical -ErrorAction SilentlyContinue | Where-Object { $_.MacAddress -eq $s.adapter } | Select-Object -First 1
 $out = @("Adapter: " + $(if ($nic -and $nic.Status -eq "Up") { "$($nic.InterfaceDescription) - $($nic.LinkSpeed)" } else { "NO LINK - check the cable, the Thunderbolt port, and that it's in a trunk port" }))
 $out += "Mode: $(if ($s.mode) { $s.mode } else { 'not set' })"
 if (Test-HyperV) { foreach ($net in @($s.networks)) {
  $na = Get-HostAdapter (Get-HvName $net)
  $ip = if ($na) { (Get-NetIPAddress -InterfaceIndex $na.ifIndex -AddressFamily IPv4 -ErrorAction SilentlyContinue).IPAddress -join ", " } else { "" }
  $out += "  " + $(if ([int]$net.vlan) { "VLAN $($net.vlan)" } else { "Untagged" }) + "   " + $(if ($na) { $na.Name } else { "$($net.name) (missing)" }) + "   " + $(if ($ip) { $ip } else { "-" })
 } }
 $out -join "`n"
}

# One run at a time (lock shared by the app, the bats and the repair task)
$lock = $null
if ($Action -in "Trunk", "Normal", "Repair") {
 for ($i = 0; $i -lt 60 -and -not $lock; $i++) { try { $lock = [IO.File]::Open("$DataDir\run.lock", "OpenOrCreate", "ReadWrite", "None") } catch { if ($Action -eq "Repair") { exit }; Start-Sleep 1 } }
}

# =====================================================================================
#  ACTIONS
# =====================================================================================
try {
 switch ($Action) {
  "State"    { Seed-Shows; Done @{ shows = @(Get-Shows); settings = (Load-Settings); adapters = @(Get-AdapterList); showsDir = $ShowsDir; version = $Version; platform = "windows"; hyperv = (Test-HyperV) } }
  "Adapters" { Done @{ adapters = @(Get-AdapterList) } }
  "ShowsDir" { Seed-Shows; Done @{ showsDir = $ShowsDir } }
  "SaveShow" { New-Item -ItemType Directory -Path $ShowsDir -Force | Out-Null; $f = Safe-File $Payload.file
               $Payload.obj | ConvertTo-Json -Depth 8 | Set-Content (Join-Path $ShowsDir $f) -Encoding UTF8; Done @{ ok = $true; file = $f; text = "Saved $f" } }
  "DeleteShow" { $p = Join-Path $ShowsDir (Safe-File $Payload.file)
               Add-Type -AssemblyName Microsoft.VisualBasic
               if (Test-Path $p) { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($p, "OnlyErrorDialogs", "SendToRecycleBin") }
               Done @{ ok = -not (Test-Path $p); text = "Moved to the Recycle Bin" } }
  "ImportShow" { $o = Read-Json $Payload.path
               if (-not $o -or -not $o.networks) { Done @{ text = "That file is not a Trunk Tool show." } }
               New-Item -ItemType Directory -Path $ShowsDir -Force | Out-Null; $f = Safe-File $Payload.path
               $o | ConvertTo-Json -Depth 8 | Set-Content (Join-Path $ShowsDir $f) -Encoding UTF8
               Done @{ shows = @(Get-Shows); file = $f; text = "Imported $f" } }
  "SavePrefs" { $s = Load-Settings; Set-Prop $s "prefs" $Payload.prefs; Save-Settings $s; Done @{ ok = $true; text = "" } }
  "Status"   { $s = Load-Settings; if (-not $s.adapter -and $Payload) { $s = $Payload }; Done @{ text = (Get-Status $s) } }
  "Trunk"    { $s = Load-Settings
               if ($Payload -and $Payload.adapter) { foreach ($k in "show", "person", "networks", "adapter", "adapterPort", "perf") { Set-Prop $s $k $Payload.$k } }
               if (-not $s.adapter -or -not $s.networks) { Fail "No trunk settings yet - open Trunk Tool first." }
               $err = Invoke-Trunk $s
               if (-not $err) { Set-Prop $s "mode" "Trunk" }
               Save-Settings $s
               Done @{ ok = (-not $err); error = $err; settings = $s } }
  "Normal"   { $s = Load-Settings
               if (-not $s.adapter -and $Payload -and $Payload.adapter) { Set-Prop $s "adapter" $Payload.adapter }
               $err = Invoke-Normal $s
               Set-Prop $s "mode" "Normal"; Save-Settings $s
               Done @{ ok = (-not $err); error = $err; settings = $s } }
  "DanteInfo" { $na = Get-Wired | Where-Object { $_.MacAddress -eq $Payload.adapter } | Select-Object -First 1
               if (-not $na) { Done @{ ok = $false; error = "That adapter isn't plugged in." } }
               $if4 = Get-NetIPInterface -InterfaceIndex $na.ifIndex -AddressFamily IPv4 -ErrorAction SilentlyContinue
               $bound = (Get-NetAdapterBinding -Name $na.Name -ComponentID ms_tcpip -ErrorAction SilentlyContinue).Enabled
               $a = Get-NetIPAddress -InterfaceIndex $na.ifIndex -AddressFamily IPv4 -ErrorAction SilentlyContinue | Sort-Object { $_.PrefixOrigin -eq "WellKnown" } | Select-Object -First 1
               $gw = (Get-NetRoute -InterfaceIndex $na.ifIndex -DestinationPrefix "0.0.0.0/0" -ErrorAction SilentlyContinue | Select-Object -First 1).NextHop
               $mask = ""; if ($a) { $b = [uint32]0; if ($a.PrefixLength -gt 0) { $b = [uint32]([math]::Pow(2, 32) - [math]::Pow(2, 32 - $a.PrefixLength)) }; $mask = (3, 2, 1, 0 | ForEach-Object { ($b -shr (8 * $_)) -band 255 }) -join "." }
               Done @{ ok = $true; text = ""; service = $na.Name; mode = $(if (-not $bound) { "off" } elseif ($if4.Dhcp -eq "Enabled") { "dhcp" } else { "manual" })
                       ip = $(if ($a) { $a.IPAddress } else { "" }); mask = $mask; router = $(if ($gw -and $gw -ne "0.0.0.0") { $gw } else { "" })
                       up = ($na.Status -eq "Up"); speed = $(if ($na.Status -eq "Up") { $na.LinkSpeed } else { "" }) } }
  "DanteSet"  { $na = Get-Wired | Where-Object { $_.MacAddress -eq $Payload.adapter } | Select-Object -First 1
               if (-not $na) { Fail "That adapter isn't plugged in." }
               $s = Load-Settings
               if ($s.mode -eq "Trunk" -and $s.adapter -eq $Payload.adapter) { Fail "That adapter carries the trunk - pick the Dante adapter." }
               Progress 20 "Preparing $($na.Name)"
               Enable-NetAdapterBinding -Name $na.Name -ComponentID ms_tcpip -ErrorAction SilentlyContinue
               if ($Payload.mode -eq "dhcp") {
                 Progress 60 "DHCP"
                 netsh interface ipv4 set address name="$($na.Name)" source=dhcp | Out-Null; $rc = $LASTEXITCODE
                 netsh interface ipv4 set dnsservers name="$($na.Name)" source=dhcp | Out-Null
                 ipconfig /renew "$($na.Name)" 2>&1 | Out-Null
                 Log "Dante adapter $($na.Name) -> DHCP"
               } else {
                 $ok = { param($x) $x -match '^\d{1,3}(\.\d{1,3}){3}$' }
                 if (-not (& $ok $Payload.ip) -or -not (& $ok $Payload.mask) -or ($Payload.router -and -not (& $ok $Payload.router))) { Fail "Check the IP, mask and router." }
                 Progress 60 $Payload.ip
                 if ($Payload.router) { netsh interface ipv4 set address name="$($na.Name)" static $Payload.ip $Payload.mask $Payload.router | Out-Null }
                 else { netsh interface ipv4 set address name="$($na.Name)" static $Payload.ip $Payload.mask | Out-Null }
                 $rc = $LASTEXITCODE
                 Log "Dante adapter $($na.Name) -> $($Payload.ip) / $($Payload.mask)$(if ($Payload.router) { " via $($Payload.router)" })"
               }
               Progress 100 "Done"
               if ($rc -ne 0) { Fail "Windows refused the change (netsh $rc) - see Activity." }
               Done @{ ok = $true } }
  "Repair"   { $s = Load-Settings; if ($s.mode -eq "Trunk") { [void](Invoke-Trunk $s) }; exit }
  default    { Done @{ text = "Unknown action $Action" } }
 }
} catch { Fail "Error: $($_.Exception.Message)" }
finally { if ($lock) { $lock.Close() } }
