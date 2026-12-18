# Trunk Tool

Set up a **VLAN trunk** on a Windows PC or a Mac, so one network cable into a switch trunk port gives you every show network (d3Net, sACN, Media, control...) as its own adapter with its own IP.

- **Any wired adapter** - pick it from a list (Sonnet, OWC, built-in, USB...).
- **Show files** - each show's VLANs live in one small file in `shows/`. Change shows by picking another file.
- **People** - each show file lists who's on the crew and their IP number. Pick a person and the IPs fill in.
- **Trunk mode / Normal mode** - one click to get the VLANs, one click to turn the same adapter back into a normal adapter (internet, DHCP).
- **Export** - make a ready-to-run Windows + Mac package for one person, with the show built in. Hand it to someone who doesn't have this repo.

---

## Get it

**Option A - download:** on GitHub click **Code > Download ZIP**, unzip it somewhere you'll keep it (e.g. Documents).
**Option B - git:** `git clone https://github.com/<owner>/trunk-tool.git`

Keep the folders together - the apps look for `shows/` next to them.

## Windows

Needs **Windows Pro** with **Hyper-V** turned on (the tool tells you if it isn't).

1. Double-click **`windows\TrunkTool.bat`** and click **Yes** for Administrator.
2. Pick the **Show**, the **Person** and the **Adapter** plugged into the trunk port.
3. Check the table. Click any cell to change a name, IP or VLAN.
4. Click **Trunk mode (apply)**.

| Button | What it does |
|---|---|
| **Trunk mode (apply)** | Builds the Hyper-V virtual switch on the adapter, one Windows adapter per network, names and static IPs (mask 255.255.255.0, no gateway - internet stays on Wi-Fi). |
| **Normal mode (internet)** | Removes the virtual switch and puts the adapter back on DHCP with its own settings, so it works like any network adapter. The auto-repair stays out of the way until you choose Trunk mode again. |
| **Export scripts...** | Makes a Windows + Mac package for the selected person. |
| **Add VLAN / Remove / Save show...** | Build or change a show file. |

**Shortcuts without the window:** `windows\Trunk_Mode.bat` and `windows\Normal_Mode.bat` switch modes in one click using your last settings. Pin them to Start or copy them to the desktop.

**Auto-repair** (tick box, on by default): Thunderbolt adapters sometimes come back as a "new" adapter after a restart or replug. While you're in **Trunk mode**, a background task (`Trunk Tool repair`) rebuilds the trunk at startup, on reconnect and every 2 minutes if needed. In **Normal mode** it does nothing.

What Trunk mode changes on the adapter (and Normal mode puts back): Jumbo Packet to 9014 or its largest value (room for the 4-byte VLAN tag - networks still use 1500), Priority & VLAN on, Energy-Efficient Ethernet off, RSC/LSO off.

## Mac

1. Double-click **`mac/TrunkTool.command`**. The first time macOS may block it: right-click > **Open** > **Open**.
   If macOS says it "is not allowed to open documents in Terminal", see Troubleshooting below, or run it from Terminal: `bash <folder>/mac/TrunkTool.command`.
2. A window opens. Pick the **Show**, **Person** and **Adapter**, and click any cell in the **Networks** table to change a label, VLAN, name or IP (**+ Add VLAN** / **✕** to add or remove).
3. Click **Trunk mode — apply VLANs** and enter your Mac password. The log at the bottom shows what changed; **Status** shows each VLAN's device and IP.

**Normal mode** removes the VLANs, puts the adapter's original name back and sets it to DHCP.
Want it in the Dock? Run **`mac/Build_Mac_App.command`** once - it makes `Trunk Tool.app` in the `mac` folder (keep it there).

macOS keeps VLANs after a restart. If the adapter is plugged into a different port and macOS gives it a new name (en7 > en10), just run Trunk mode again.

## Show files

`shows/<show>.json` - copy `shows/_template.json` to start a new show (files starting with `_` are hidden from the list), or build it in the app and click **Save show**.

```json
{
  "show": "Maluma",
  "switch": "UniFi Pro XG 24 - laptop trunk ports 18-21 (Native CONTROL, Tagged 10/20/30/50)",
  "networks": [
    { "label": "CONTROL", "vlan": 0,  "subnet": "192.168.1.0/24", "name": "CONTROL" },
    { "label": "d3Net",   "vlan": 10, "subnet": "10.0.10.0/24",   "name": "A - d3Net 10Gbit" }
  ],
  "people": [
    { "name": "Dwain - Lenovo", "host": 198 },
    { "name": "Dwain - MacBook Pro", "host": 100, "ips": { "VX Control": "10.0.50.199" } }
  ],
  "notes": [ "sACN servers: Director 10.10.0.101 ..." ]
}
```

- `vlan` **0** = untagged (the trunk port's native VLAN).
- A person's IP = the subnet's first three numbers + their `host` number. Use `ips` for exceptions.
- `name` is what shows in Network Connections / System Settings. disguise convention: `A - d3Net`, `B - sACN`, `C - Media`; use `10Gbit` or `1Gbit` to match the port (Media is always 10Gbit).
- In the app, an empty IP = no IP on that network; name `-` = leave the adapter's name alone.

Commit show files to the repo so the whole team has them.

## The switch side

Every port a laptop plugs into must be a **trunk**: native VLAN = the untagged network (e.g. CONTROL), tagged = all the show VLANs. On UniFi: Port Manager > Native VLAN = CONTROL, Tagged VLAN Management = Custom with the VLANs ticked. Server ports are access ports (one native VLAN, Block All).

## Troubleshooting

| Problem | Fix |
|---|---|
| Mac: "TrunkTool.command can't be opened because ... is not allowed to open documents in Terminal" | Move the folder out of Downloads (e.g. to Documents) in Finder, then in Terminal: `xattr -dr com.apple.quarantine ~/Documents/trunk-tool` and `bash ~/Documents/trunk-tool/mac/TrunkTool.command`. After that, double-clicking works. |
| "Hyper-V is not turned on" | Administrator PowerShell: `Enable-WindowsOptionalFeature -Online -FeatureName Microsoft-Hyper-V -All`, restart. Needs Windows Pro. |
| Adapter links at 5G not 10G, or nothing answers | Use the laptop's **Thunderbolt** port (not plain USB-C) and a short Cat6A cable. Check the switch port is a trunk. |
| Small pings work, big transfers stall, devices appear then drop | Full-size VLAN packets are being dropped: Jumbo Packet on the physical adapter must be above 1522 (Trunk mode sets this). Test: `ping -f -l 1472 <server>` (Win) / `ping -D -s 1472 <server>` (Mac). |
| Pixelhue P20 appears in PixelFlow then disappears | Use PixelFlow V3.0.0 or later, plus the Jumbo Packet fix above. |
| VLANs come back when I want the adapter for internet | Click **Normal mode** (or `Normal_Mode.bat`). This also removes the older "Maluma VLANs" task. |
| Windows blue-screens every few minutes, 0x10E VIDEO_MEMORY_MANAGEMENT_INTERNAL, with `WorkloadsSessionHost.exe` crashes | Not the VLANs - Windows AI Fabric. `Stop-Service WSAIFabricSvc -Force; Set-Service WSAIFabricSvc -StartupType Disabled` |

Windows log: `C:\ProgramData\TrunkTool\trunktool.log` · settings: `C:\ProgramData\TrunkTool\settings.json`
Mac settings: `~/Library/Application Support/TrunkTool/settings.json`
