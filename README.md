# Trunk Tool

Set up a **VLAN trunk** on a Windows PC or a Mac, so one network cable into a switch trunk port gives you every show network (d3Net, sACN, Media, control...) as its own adapter with its own IP.

- **Any wired adapter** - pick it from a list (Sonnet, OWC, built-in, USB...).
- **Shows** - each show's VLANs and crew live in one small file. Make a new show, edit the table, click **Apply** and it's live straight away (saving is optional). **Save** keeps it for next time.
- **People** - pick who you are and your IPs fill in.
- **One switch** - Trunk on gives you the VLANs; trunk off turns the same adapter back into a normal adapter (internet, DHCP).
- **Real apps** - `Trunk Tool.app` on the Mac, `Trunk Tool.exe` on Windows. Same window on both, follows light/dark mode.

---

## Install

Download from the **[latest release](https://github.com/dwain-stratosvisual/trunk-tool/releases/latest)**:

| | |
|---|---|
| **Mac** | `TrunkTool-x.y.z.dmg` - open it and drag **Trunk Tool** onto **Applications**. First open: right-click > **Open** > **Open** (it isn't signed by Apple). Works on Apple Silicon and Intel. |
| **Windows** | `TrunkTool-Setup-x.y.z.exe` - installs to Program Files with a Start menu entry (and optional desktop shortcut). If Windows says "protected your PC": **More info** > **Run anyway**. Uninstall from Settings > Apps. Needs **Windows Pro with Hyper-V** (the app tells you if it isn't on). |
| No install | `TrunkTool-Windows-x.y.z.zip` / `TrunkTool-Mac-x.y.z.zip` - unzip and run. |

Shows are kept in **Documents > Trunk Tool > Shows** on both (the app's **Folder** button opens it). The app starts with no shows - click **+** to make one, or **Import** a show file someone sent you. Shows in the repo's `shows/` folder are copied there the first time. Share a show by sending its `.json` file - the other person clicks **Import**.

**Make a new release:** Actions > **Release** > Run workflow (enter a version like `1.0.1`), or push a tag `v1.0.1`. GitHub builds both apps and attaches them to the release.

**Run from the repo instead** (for development): Mac `mac/TrunkTool.command`, or `mac/Build_Mac_App.command` to build the app into /Applications. Windows (needs the .NET 8 SDK): `python build.py` then `pwsh windows\Build_Windows_App.ps1 -Version 1.2.0` builds `out\Trunk Tool`. After editing `src/ui.html` or `src/mac.js`, run `python3 build.py`.

## Using it

1. Pick a show on the left (or **+** for a new one).
2. Pick the **Person** and the **Adapter** plugged into the switch's trunk port (green dot = cable connected).
3. Check the **Networks** table - click any cell to change it, **Add Network** for another VLAN.
4. Turn the switch on (Mac asks for your password). A progress bar shows each step. Change something later? Click **Apply Changes**.
5. Turn it off to use the adapter for normal internet.

**Status** shows each network's adapter and IP. **Activity** shows what was changed.

### Rack monitor
Each show has a **Rack** tab: the devices in the media server rack, saved in the show file so the whole team gets them.

- **Add Device** - media server (one NIC per show network - type one IP like `10.0.10.10` and the others fill in with `.10`), video router (Videohub), LED / video processor (Pixelhue), audio / Dante, or other. Add or remove NICs on any device.
- **Monitor** - turn it on and every IP is pinged every 1-30 s. Green = answering (with the response time), red = no answer, with a pop-up when something stops answering. The **Rack** tab badge shows e.g. `7/8` from anywhere in the show.
- **Trail** - each NIC has a live history (5-60 min): the line is the response time, red bars are missed pings.
- **Three views** - **List** (edit devices, NICs, IPs and each device's height in rack units), **Compact** (every device as a tile with mini trails - see the whole rack at once) and **Rack** (your road case with a faceplate per device and a labelled indicator light per NIC). Media servers can use a **disguise** faceplate (gx 3, gx 2c, vx 4, vx 2, rx II - pick it in List view, or add a "disguise media server"). In Rack view set the case size (e.g. 28U, double wide), drag faceplates to where they really are, drop one outside the case to take it out, click one to edit it.
- **Connected properly?** - each NIC shows which network it's on (`d3Net · VLAN 10`). If this computer has no adapter on that subnet it says **Not connected** - turn the trunk on, or check the switch port.

### Performance (Trunk tab)
- **Jumbo frames** - saved in the show. Pick the networks that carry big copies (e.g. Content) and the switch's largest frame (Netgear AV Line: 9014). Trunk Tool sets the MTU 4 bytes under that on tagged networks (8996 for 9014) to leave room for the VLAN tag, so no packets are silently dropped. The switch and the servers' NICs (Jumbo Packet 9014) must be set to jumbo too.
- **Fast file copies** (Windows, this computer, on by default) - offloads on (LSO, RSC, software RSC, vRSS) and the biggest receive / transmit buffers on the trunk adapter. Hyper-V handles a USB adapter's traffic on one CPU core; this plus jumbo took a trunk copy from 165 MB/s to about 680 MB/s. Turn it off to get the old cautious settings.
- Changing either while the trunk is on shows **Apply Changes**. Everything is re-applied each time the trunk turns on and by the auto-repair task.

### Uplink
Each show has an **Uplink** tab: your media servers as gx-style faceplates, with each server's share (`d3 Projects`) linked into its own folder in **Trunk Tool Links** in your home folder.

- **Auto Link** - when on, every server links itself as soon as it's reachable. Unplug the dock and plug it back in: the servers come back on their own and the d3 logos light up again. A server that drops off shows **SERVER LOST** in amber.
- **The front screen** shows the name, IP and free space (e.g. `2.68 TB free of 13.97 TB`) with a capacity bar that turns red under 10 % free.
- **Hover a server** for Open / Link / Settings. Double-click opens its folder. **Settings** sets the model, which NIC to link through (Show default unless you pick one), the share name, username (blank = guest) and password.
- **Renaming a server** keeps it linked: the link moves to the folder with the new name. A share you already opened with Finder (Cmd-K) or Explorer is linked to instead of mounted twice.
- **Windows:** each linked server is kept on its **Link via** network (Windows would otherwise spread a copy over d3Net, sACN and Content at once), and its login is saved in Credential Manager so Explorer, FreeFileSync and other apps can open the linked folders without the "guest access blocked" error. Both are on by default in Preferences → Uplink and are re-done automatically after the trunk is rebuilt.
- Passwords are kept in the Mac's Keychain or your Windows account, never in the show file. Servers come from the show's Rack, so adding one in either tab adds it to both.
- **Link via** (next to Single / Double wide) picks the network every server links through, saved in the show. Auto uses a network called **Content**, then **Media**. Changing it moves all servers over and relinks the linked ones on their new IPs; a single server can still be pinned to another network in its Settings.
- **Your own logo** - Preferences → Uplink → **Choose Image…** replaces the disguise logo on every faceplate (PNG, JPG or SVG; a plain black or white background is removed for you). **Use Default** puts the disguise logo back. Sliders below it set **Logo size**, **Glow amount**, **Pulse depth**, **Pulse speed** and **Ripple delay**, and **Ripple pattern** picks how the pulse moves through the rack (Together, Top to bottom, One by one). **Reset All** puts them back. It's stored in your preferences on this computer, not in show files.
- Mac: the share is mounted at `~/Trunk Tool Links/<server>` (no admin password needed). Windows: `%USERPROFILE%\Trunk Tool Links\<server>` is a folder link to `\\<ip>\<share>`.

### Dante
Dante can't run over the VLAN trunk, so it gets its own adapter (e.g. the USB / dock 1G port). The **Dante** tab shows that adapter's live IP, mask, router and link.

- **DHCP** - one tap when the gig hands out addresses. With no DHCP server the adapter falls back to 169.254.x.x, which Dante also uses.
- **Fixed IP** - your IP, mask and optional router (leave it empty so internet stays on Wi-Fi).
- **Presets** - save fixed IPs by venue or show and switch with one tap.
- It won't touch the adapter that carries the trunk. Settings are kept on this computer, not in show files. The Mac asks for your password, like turning the trunk on.

### Preferences
Click **Preferences** at the bottom of the sidebar (or Ctrl/Cmd + ,). Everything saves as you type and stays on this computer.

| Setting | What it does |
|---|---|
| **Theme** | System (follows your Mac / Windows), Light or Dark. The sun / moon button at the bottom of the sidebar flips it in one click. |
| **My name** | You appear in the Person list of every show, even shows you're not in yet. |
| **Last number of my IPs** | e.g. 100 gives you .100 on every network of a show you're not in. |
| **Default adapter** | Used when the adapter you used last isn't plugged in. |
| **Pick me when I open a show** | Opening a show selects you automatically. |
| **Use my adapter names in every show** | Networks with the same name as in **My networks** (e.g. `d3Net`, any capitals) get your adapter name, whatever the show file says. Your names never get written into the show file unless you edit that cell. |
| **My networks** | What new shows start with. **My IP** overrides your last number on one network (e.g. VX Control .199). |

If you're already in a show, the show's IPs for you win - preferences fill in only what the show doesn't have.

### Windows details
Trunk on builds a Hyper-V virtual switch on the adapter, one Windows adapter per network with its name and static IP (mask 255.255.255.0, no gateway - internet stays on Wi-Fi). It also sets Jumbo Packet to 9014 or the largest value (room for the 4-byte VLAN tag - networks still use 1500), Priority & VLAN on, Energy-Efficient Ethernet off, RSC/LSO off. Trunk off puts all of that back and sets DHCP.

**Auto-repair:** Thunderbolt adapters sometimes come back as a "new" adapter after a restart or replug. While the trunk is on, a background task (`Trunk Tool repair`) rebuilds it at startup, on reconnect and every 2 minutes if needed. While it's off, the task does nothing.

**Shortcuts without the window:** `Trunk_Mode.bat` / `Normal_Mode.bat` (in the app folder) switch using your last settings.

### Mac details
Trunk on creates one macOS VLAN per network on the adapter with its name and static IP (no gateway). Trunk off removes them, puts the adapter's name back and sets DHCP. macOS keeps VLANs after a restart. If the adapter gets a new name (en7 > en10) because it's in a different port, pick it again and click Apply.

## Show files

Build shows in the app, or by hand from `shows/_template.json` (files starting with `_` are hidden). The format:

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

Shows in the repo's `shows/` folder are built into each release.

## The switch side

Every port a laptop plugs into must be a **trunk**: native VLAN = the untagged network (e.g. CONTROL), tagged = all the show VLANs. On UniFi: Port Manager > Native VLAN = CONTROL, Tagged VLAN Management = Custom with the VLANs ticked. Server ports are access ports (one native VLAN, Block All).

## Troubleshooting

| Problem | Fix |
|---|---|
| Mac: "Trunk Tool is damaged" or "can't be opened" | In Terminal: `xattr -dr com.apple.quarantine "/Applications/Trunk Tool.app"`, then open it again. |
| Windows: "needs the Microsoft Edge WebView2 Runtime" | Click Yes and install it (free, from Microsoft). Windows 11 already has it. |
| "Hyper-V is not turned on" | Administrator PowerShell: `Enable-WindowsOptionalFeature -Online -FeatureName Microsoft-Hyper-V -All`, restart. Needs Windows Pro. |
| Adapter links at 5G not 10G, or nothing answers | Use the laptop's **Thunderbolt** port (not plain USB-C) and a short Cat6A cable. Check the switch port is a trunk. |
| Small pings work, big transfers stall, devices appear then drop | Full-size VLAN packets are being dropped: Jumbo Packet on the physical adapter must be above 1522 (Trunk mode sets this). Test: `ping -f -l 1472 <server>` (Win) / `ping -D -s 1472 <server>` (Mac). |
| Pixelhue P20 appears in PixelFlow then disappears | Use PixelFlow V3.0.0 or later, plus the Jumbo Packet fix above. |
| VLANs come back when I want the adapter for internet | Click **Normal mode** (or `Normal_Mode.bat`). This also removes the older "Maluma VLANs" task. |
| Windows blue-screens every few minutes, 0x10E VIDEO_MEMORY_MANAGEMENT_INTERNAL, with `WorkloadsSessionHost.exe` crashes | Not the VLANs - Windows AI Fabric. `Stop-Service WSAIFabricSvc -Force; Set-Service WSAIFabricSvc -StartupType Disabled` |

Windows log: `C:\ProgramData\TrunkTool\trunktool.log` · settings: `C:\ProgramData\TrunkTool\settings.json`
Mac settings: `~/Library/Application Support/TrunkTool/settings.json` · shows (both): `Documents/Trunk Tool/Shows`
