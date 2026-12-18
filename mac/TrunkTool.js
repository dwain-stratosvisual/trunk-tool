// =====================================================================================
//  TRUNK TOOL for macOS - VLAN trunk setup for any wired adapter
// =====================================================================================
//  Double-click TrunkTool.command (or the app made by Build_Mac_App.command).
//  A window opens: pick the show, person and adapter, edit the table, click Trunk mode.
//  Normal mode removes the VLANs and puts the adapter back on DHCP (internet).
// =====================================================================================
ObjC.import('Foundation');
ObjC.import('AppKit');
ObjC.import('WebKit');
var app = Application.currentApplication();
app.includeStandardAdditions = true;

var EMBEDDED = null;   // EMBEDDED-SHOW (exported scripts put a show and person here)

var TITLE = 'Trunk Tool';
var HOME = $.NSHomeDirectory().js;
var DATA_DIR = HOME + '/Library/Application Support/TrunkTool';
var SETTINGS = DATA_DIR + '/settings.json';
var TOOL_DIR = '';

// ---------- files and shell ----------
function readText(p) { var s = $.NSString.stringWithContentsOfFileEncodingError(p, $.NSUTF8StringEncoding, null); return s.isNil() ? null : s.js; }
function writeText(p, t) { $(t).writeToFileAtomicallyEncodingError(p, true, $.NSUTF8StringEncoding, null); }
function exists(p) { return $.NSFileManager.defaultManager.fileExistsAtPath(p); }
function mkdirs(p) { $.NSFileManager.defaultManager.createDirectoryAtPathWithIntermediateDirectoriesAttributesError(p, true, $(), null); }
function listDir(p) { var a = $.NSFileManager.defaultManager.contentsOfDirectoryAtPathError(p, null); return a.isNil() ? [] : a.js.map(function (x) { return x.js; }); }
function readJson(p) { var t = readText(p); if (!t) return null; try { return JSON.parse(t.replace(/^\uFEFF/, '')); } catch (e) { return null; } }
function parentDir(p) { return p.replace(/\/[^\/]*\/?$/, ''); }
// doShellScript returns lines separated by \r - turn them back into \n
function sh(cmd) { try { return app.doShellScript(cmd).replace(/\r/g, '\n'); } catch (e) { return ''; } }
function q(s) { return "'" + String(s).replace(/'/g, "'\\''") + "'"; }

// ---------- shows ----------
function showsDir() { return parentDir(TOOL_DIR) + '/shows'; }
function loadShows() {
  var list = [];
  if (EMBEDDED) list.push({ title: EMBEDDED.show + ' (built in)', path: null, embedded: EMBEDDED,
    obj: { show: EMBEDDED.show, 'switch': EMBEDDED['switch'], networks: EMBEDDED.networks, people: [{ name: EMBEDDED.person, host: 0 }], notes: EMBEDDED.notes || [] } });
  listDir(showsDir()).filter(function (f) { return /\.json$/i.test(f) && f[0] !== '_'; }).sort().forEach(function (f) {
    var o = readJson(showsDir() + '/' + f); if (o && o.networks) list.push({ title: o.show + '  (' + f + ')', path: showsDir() + '/' + f, obj: o });
  });
  if (!list.length) list.push({ title: 'New show', path: null, obj: { show: 'New show', networks: [{ label: 'CONTROL', vlan: 0, name: 'CONTROL', subnet: '192.168.1.0/24' }], people: [], notes: [] } });
  return list;
}
function personIp(net, p) {
  if (p && p.ips && p.ips[net.label]) return p.ips[net.label];
  if (!p || !net.subnet || !p.host) return net.ip || '';
  return net.subnet.split('/')[0].split('.').slice(0, 3).join('.') + '.' + p.host;
}
function networksFor(show, personName) {
  if (EMBEDDED && show.show === EMBEDDED.show && personName === EMBEDDED.person) return JSON.parse(JSON.stringify(EMBEDDED.networks));
  var p = (show.people || []).filter(function (x) { return x.name === personName; })[0];
  return show.networks.map(function (n) { return { label: n.label, vlan: +n.vlan, name: n.name, ip: personIp(n, p) }; });
}

// ---------- adapters ----------
function adapters() {
  var out = [], port = null;
  sh('networksetup -listallhardwareports').split('\n').forEach(function (l) {
    l = l.trim();
    var m = /^Hardware Port: (.*)$/.exec(l); if (m) { port = m[1]; return; }
    m = /^Device: (en\d+)$/.exec(l);
    if (m && port && !/Wi-Fi|Bluetooth|Thunderbolt Bridge|^Thunderbolt \d/.test(port)) {
      var ifc = sh('ifconfig ' + m[1] + ' 2>/dev/null');
      var up = /status: active/.test(ifc);
      var sp = (/media: autoselect \(([^ <)]*)/.exec(ifc) || [])[1] || '';
      out.push({ dev: m[1], port: port, label: port + ' (' + m[1] + ')  \u00b7  ' + (up ? 'connected ' + sp : 'not connected'), up: up });
    }
  });
  return out.sort(function (a, b) { return (b.up ? 1 : 0) - (a.up ? 1 : 0); });
}

// ---------- shell helpers used inside the admin script ----------
var SH_HELPERS = [
  'svc_for_dev() { networksetup -listnetworkserviceorder | awk -v d="$1" \'/^\\([0-9*]+\\) /{n=$0; sub(/^\\([0-9*]+\\) /,"",n)} index($0,"Device: " d ")"){print n; exit}\'; }',
  'vlan_dev() { networksetup -listVLANs | awk -v n="$1" \'/User Defined Name:/{sub(/.*Name: /,""); c=($0==n)} c && /Port\\):/{print $NF; exit}\'; }',
  'remove_tags() { networksetup -listVLANs | awk \'/User Defined Name:/{sub(/.*Name: /,""); n=$0} /Parent Device:/{p=$NF} /^Tag:/{print n"|"p"|"$NF}\' | sort -u | while IFS="|" read -r n p t; do case " $1 " in *" $t "*) echo "Removing VLAN $t ($n on $p)"; networksetup -deleteVLAN "$n" "$p" "$t";; esac; done; }'
].join('\n');

function runAdmin(script) {
  var f = '/tmp/trunktool_' + Date.now() + '.sh';
  writeText(f, '#!/bin/bash\n' + SH_HELPERS + '\n' + script + '\n');
  try { return app.doShellScript('/bin/bash ' + q(f) + ' 2>&1; rm -f ' + q(f), { administratorPrivileges: true, withPrompt: 'Trunk Tool needs your password to change network settings.' }).replace(/\r/g, '\n'); }
  catch (e) { sh('rm -f ' + q(f)); return 'Cancelled or failed: ' + e.message; }
}

// ---------- settings ----------
function loadSettings() { return readJson(SETTINGS) || {}; }
function saveSettings(s) { mkdirs(DATA_DIR); writeText(SETTINGS, JSON.stringify(s, null, 2)); }

// ---------- actions (return text for the log) ----------
function trunk(s) {
  var tags = s.networks.filter(function (n) { return +n.vlan > 0; }).map(function (n) { return +n.vlan; });
  var old = (s.lastTags || []).concat(tags);
  var L = ['remove_tags ' + q(old.join(' '))];
  s.networks.filter(function (n) { return +n.vlan > 0; }).forEach(function (n) {
    var name = (n.name && n.name !== '-') ? n.name : n.label;
    L.push('echo "VLAN ' + n.vlan + '  ' + name.replace(/["$`\\]/g, '') + '  ->  ' + (n.ip || 'no IP') + '"');
    L.push('networksetup -createVLAN ' + q(name) + ' ' + q(s.adapter) + ' ' + (+n.vlan));
    L.push('d=$(vlan_dev ' + q(name) + '); svc=$(svc_for_dev "$d")');
    L.push('[ -z "$svc" ] && { networksetup -createnetworkservice ' + q(name) + ' "$d"; svc=' + q(name) + '; }');
    L.push('[ "$svc" != ' + q(name) + ' ] && networksetup -renamenetworkservice "$svc" ' + q(name) + ' && svc=' + q(name));
    L.push(n.ip ? 'networksetup -setmanual "$svc" ' + q(n.ip) + ' 255.255.255.0' : 'networksetup -setv4off "$svc"');
  });
  var u = s.networks.filter(function (n) { return +n.vlan === 0; })[0];
  L.push('base=$(svc_for_dev ' + q(s.adapter) + ')');
  if (u) {
    if (u.name && u.name !== '-') L.push('[ -n "$base" ] && [ "$base" != ' + q(u.name) + ' ] && networksetup -renamenetworkservice "$base" ' + q(u.name) + ' && base=' + q(u.name));
    L.push('echo "Untagged  ' + (u.name || '').replace(/["$`\\]/g, '') + '  ->  ' + (u.ip || 'no IP') + '"');
    L.push(u.ip ? '[ -n "$base" ] && networksetup -setmanual "$base" ' + q(u.ip) + ' 255.255.255.0' : '[ -n "$base" ] && networksetup -setv4off "$base"');
  } else L.push('[ -n "$base" ] && networksetup -setv4off "$base"');
  L.push('sleep 2; echo "Done - trunk is on."');
  var out = runAdmin(L.join('\n'));
  if (!/^Cancelled/.test(out)) { s.lastTags = tags; s.mode = 'Trunk'; }
  saveSettings(s);
  return out;
}
function normal(s) {
  var tags = (s.lastTags || []).concat(s.networks.filter(function (n) { return +n.vlan > 0; }).map(function (n) { return +n.vlan; }));
  var L = ['remove_tags ' + q(tags.join(' ')),
    'base=$(svc_for_dev ' + q(s.adapter) + ')',
    '[ -n "$base" ] && [ "$base" != ' + q(s.adapterPort) + ' ] && networksetup -renamenetworkservice "$base" ' + q(s.adapterPort) + ' && base=' + q(s.adapterPort),
    '[ -n "$base" ] && networksetup -setdhcp "$base" && echo "$base is a normal adapter again (DHCP)."'];
  var out = runAdmin(L.join('\n'));
  if (!/^Cancelled/.test(out)) s.mode = 'Normal';
  saveSettings(s);
  return out;
}
function status(s) {
  if (!s.adapter) return 'Pick an adapter first.';
  var ifc = sh('ifconfig ' + s.adapter + ' 2>/dev/null');
  var lines = ['Adapter ' + s.adapter + ': ' + (/status: active/.test(ifc) ? 'connected ' + ((/media: autoselect \(([^ <)]*)/.exec(ifc) || [])[1] || '') : 'NO LINK')];
  var vl = sh('networksetup -listVLANs');
  s.networks.forEach(function (n) {
    var dev = s.adapter;
    if (+n.vlan) { var m = new RegExp('User Defined Name: ' + n.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\n[^\\n]*\\n[^\\n]*Port\\): (vlan\\d+)').exec(vl); dev = m ? m[1] : ''; }
    var ip = dev ? sh('ifconfig ' + dev + ' 2>/dev/null | awk \'/inet /{print $2; exit}\'') : '';
    lines.push('  ' + (+n.vlan ? 'VLAN ' + n.vlan : 'untagged') + '   ' + n.name + '   ' + (dev || 'missing') + '   ' + (ip || '-'));
  });
  return lines.join('\n');
}
function saveShow(entry, nets) {
  var o = JSON.parse(JSON.stringify(entry.obj));
  o.networks = nets.map(function (n) { return { label: n.label, vlan: +n.vlan, subnet: n.ip ? n.ip.split('.').slice(0, 3).join('.') + '.0/24' : '', name: n.name }; });
  var name;
  try { name = app.displayDialog('Save show file as (in the shows folder):', { defaultAnswer: entry.path ? entry.path.split('/').pop() : o.show.toLowerCase().replace(/[^a-z0-9]+/g, '-') + '.json', withTitle: TITLE }).textReturned.trim(); } catch (e) { return 'Cancelled.'; }
  if (!name) return 'Cancelled.';
  if (!/\.json$/i.test(name)) name += '.json';
  mkdirs(showsDir()); writeText(showsDir() + '/' + name, JSON.stringify(o, null, 2));
  return 'Saved ' + showsDir() + '/' + name + ' (IPs saved as subnets; each person\'s last number comes from "people").';
}
function exportScripts(show, person, nets) {
  var dest;
  try { dest = app.chooseFolder({ withPrompt: 'Where should the scripts for ' + person + ' go?' }).toString(); } catch (e) { return 'Cancelled.'; }
  var folder = dest + '/' + (show.show + ' - ' + person).replace(/[\/:*?"<>|\\]/g, '_');
  mkdirs(folder + '/windows'); mkdirs(folder + '/mac');
  var embed = JSON.stringify({ show: show.show, 'switch': show['switch'] || '', person: person, networks: nets, notes: show.notes || [] });
  var js = readText(TOOL_DIR + '/TrunkTool.js').split('\n').map(function (l) { return /^var EMBEDDED = /.test(l) ? 'var EMBEDDED = ' + embed + ';   // EMBEDDED-SHOW' : l; }).join('\n');
  writeText(folder + '/mac/TrunkTool.js', js);
  ['TrunkTool.command', 'Build_Mac_App.command'].forEach(function (f) { if (exists(TOOL_DIR + '/' + f)) { writeText(folder + '/mac/' + f, readText(TOOL_DIR + '/' + f)); sh('chmod +x ' + q(folder + '/mac/' + f)); } });
  var winDir = parentDir(TOOL_DIR) + '/windows';
  var ps = readText(winDir + '/TrunkTool.ps1');
  if (ps) {
    ps = ps.split(/\r?\n/).map(function (l) { return /^\$Embedded = /.test(l) ? "$Embedded = '" + embed.replace(/'/g, "''") + "'   # EMBEDDED-SHOW" : l; }).join('\r\n');
    writeText(folder + '/windows/TrunkTool.ps1', '\uFEFF' + ps.replace(/^\uFEFF/, ''));
    ['TrunkTool.bat', 'Trunk_Mode.bat', 'Normal_Mode.bat'].forEach(function (f) { if (exists(winDir + '/' + f)) writeText(folder + '/windows/' + f, readText(winDir + '/' + f)); });
  }
  var rd = ['Trunk Tool - ' + show.show + ' - ' + person, '', 'Windows: double-click windows\\TrunkTool.bat', 'Mac: double-click mac/TrunkTool.command (first time: right-click > Open)', ''];
  nets.forEach(function (n) { rd.push(n.label + '   ' + (+n.vlan ? 'VLAN ' + n.vlan : 'untagged') + '   ' + n.name + '   ' + (n.ip ? n.ip + '/24' : 'no IP')); });
  writeText(folder + '/README.txt', rd.concat([''], show.notes || []).join('\n'));
  sh('open ' + q(folder));
  return 'Exported Windows + Mac scripts to ' + folder;
}

// ---------- messages from the window ----------
function settingsFrom(d) {
  var s = loadSettings();
  if (d.adapter) { s.adapter = d.adapter; s.adapterPort = d.adapterPort; }
  s.show = d.show; s.person = d.person; s.networks = d.networks;
  return s;
}
function handle(msg) {
  var d = msg.data || {};
  switch (msg.action) {
    case 'state': return { shows: loadShows(), settings: loadSettings(), adapters: adapters(), host: sh('scutil --get ComputerName').trim() };
    case 'adapters': return { adapters: adapters() };
    case 'trunk': { var s1 = settingsFrom(d); return { text: trunk(s1), settings: loadSettings() }; }
    case 'normal': { var s2 = settingsFrom(d); if (!s2.adapter) return { text: 'Pick the adapter first.' }; return { text: normal(s2), settings: loadSettings() }; }
    case 'status': { var s3 = loadSettings(); if (!s3.adapter) s3 = settingsFrom(d); return { text: status(s3) }; }
    case 'saveShow': return { text: saveShow(d.showEntry, d.networks), shows: loadShows() };
    case 'export': return { text: exportScripts(d.showEntry.obj, d.person, d.networks) };
  }
  return { text: 'Unknown action ' + msg.action };
}

// =====================================================================================
//  WINDOW
// =====================================================================================
var UI_HTML = `<!DOCTYPE html>
<html><head><meta charset="utf-8">
<style>
:root{--bg:#0f1115;--panel:#171a21;--line:#262b36;--text:#e7eaf0;--dim:#8b93a3;--accent:#10b981;--blue:#3b82f6;--red:#ef4444;--amber:#f59e0b}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--text);font:13px -apple-system,BlinkMacSystemFont,"Segoe UI",Helvetica,Arial,sans-serif;-webkit-user-select:none}
header{display:flex;align-items:center;justify-content:space-between;padding:16px 20px;border-bottom:1px solid var(--line);background:linear-gradient(180deg,#141821,#0f1115)}
h1{margin:0;font-size:18px;font-weight:600;letter-spacing:.2px}
h1 span{color:var(--dim);font-weight:400;font-size:13px;margin-left:8px}
.badge{padding:5px 12px;border-radius:999px;font-weight:600;font-size:12px;border:1px solid}
.badge.trunk{color:var(--accent);border-color:#10b98155;background:#10b98115}
.badge.normal{color:var(--blue);border-color:#3b82f655;background:#3b82f615}
.badge.unset{color:var(--dim);border-color:var(--line)}
main{padding:16px 20px 12px}
.card{background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:14px 16px;margin-bottom:14px}
.card h2{margin:0 0 10px;font-size:11px;text-transform:uppercase;letter-spacing:1px;color:var(--dim);font-weight:600}
.row{display:grid;grid-template-columns:80px 1fr auto;gap:8px 10px;align-items:center}
label{color:var(--dim)}
select,input{width:100%;background:#0f1218;color:var(--text);border:1px solid var(--line);border-radius:6px;padding:7px 9px;font:inherit;-webkit-user-select:text;outline:none}
select:focus,input:focus{border-color:var(--blue);box-shadow:0 0 0 3px #3b82f633}
input.bad{border-color:var(--red);box-shadow:0 0 0 3px #ef444433}
button{font:inherit;border-radius:7px;border:1px solid var(--line);background:#1f2430;color:var(--text);padding:7px 14px;cursor:pointer}
button:hover{background:#262c3a}
button.primary{background:var(--accent);border-color:var(--accent);color:#04130d;font-weight:600}
button.primary:hover{background:#0ea371}
button.blue{background:var(--blue);border-color:var(--blue);color:#fff;font-weight:600}
button.blue:hover{background:#2f6fde}
button.icon{padding:5px 9px;color:var(--dim)}
button.icon:hover{color:var(--red)}
button:disabled{opacity:.5;cursor:default}
table{width:100%;border-collapse:collapse}
th{text-align:left;color:var(--dim);font-weight:500;font-size:11px;text-transform:uppercase;letter-spacing:.6px;padding:0 6px 6px}
td{padding:3px 6px}
td.vlan input{width:70px;text-align:center}
td.ip input{font-family:ui-monospace,Menlo,monospace}
.hint{color:var(--dim);font-size:11.5px;margin-top:8px;line-height:1.5}
.actions{display:flex;gap:10px;align-items:center}
.actions .spacer{flex:1}
.actions button.big{padding:10px 18px;font-size:14px}
#log{margin-top:12px;background:#0b0d11;border:1px solid var(--line);border-radius:8px;padding:10px 12px;font:11.5px ui-monospace,Menlo,monospace;color:#b8c0cf;white-space:pre-wrap;height:120px;overflow:auto;-webkit-user-select:text}
.notes{color:var(--dim);font-size:12px;margin-top:6px}
</style></head>
<body>
<header>
 <h1>Trunk Tool <span id="host"></span></h1>
 <div id="badge" class="badge unset">Mode: not set</div>
</header>
<main>
 <div class="card">
  <h2>Setup</h2>
  <div class="row">
   <label>Show</label><select id="show"></select><span></span>
   <label>Person</label><select id="person"></select><span></span>
   <label>Adapter</label><select id="adapter"></select><button id="refresh">Refresh</button>
  </div>
  <div class="notes" id="notes"></div>
 </div>

 <div class="card">
  <h2>Networks</h2>
  <table>
   <thead><tr><th>Network</th><th>VLAN</th><th>Name (System Settings)</th><th>IP address</th><th></th></tr></thead>
   <tbody id="nets"></tbody>
  </table>
  <div class="actions" style="margin-top:10px">
   <button id="add">+ Add VLAN</button>
   <span class="spacer"></span>
   <button id="saveShow">Save show file&hellip;</button>
   <button id="export">Export Windows + Mac scripts&hellip;</button>
  </div>
  <div class="hint">VLAN 0 = untagged (the port's native VLAN). Mask is always 255.255.255.0, no router &mdash; internet stays on Wi-Fi. Leave an IP empty for no IP.</div>
 </div>

 <div class="actions">
  <button id="status">Status</button>
  <span class="spacer"></span>
  <button id="normal" class="blue big">Normal mode &mdash; internet</button>
  <button id="trunk" class="primary big">Trunk mode &mdash; apply VLANs</button>
 </div>
 <div id="log"></div>
</main>
<script>
var S = { shows: [], settings: {}, adapters: [], show: null, nets: [] };
var pending = {}, seq = 0;
function call(action, data) {
  return new Promise(function (ok) { var id = ++seq; pending[id] = ok;
    window.webkit.messageHandlers.tt.postMessage(JSON.stringify({ id: id, action: action, data: data || {} })); });
}
window.TT = { reply: function (id, res) { var f = pending[id]; delete pending[id]; if (f) f(res); } };
function $(id) { return document.getElementById(id); }
function log(t) { var l = $('log'); l.textContent += (l.textContent ? '\\n' : '') + t; l.scrollTop = l.scrollHeight; }
function opt(sel, items, value) { sel.innerHTML = ''; items.forEach(function (it) { var o = document.createElement('option'); o.value = it.v; o.textContent = it.t; if (it.v === value) o.selected = true; sel.appendChild(o); }); }
function validIp(ip) { var m = /^(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})$/.exec(ip); return !!m && [1,2,3,4].every(function (i) { return +m[i] <= 255; }); }
function personIp(n, p) {
  if (p && p.ips && p.ips[n.label]) return p.ips[n.label];
  if (!p || !n.subnet || !p.host) return n.ip || '';
  return n.subnet.split('/')[0].split('.').slice(0, 3).join('.') + '.' + p.host;
}
function setBadge(mode) { var b = $('badge'); b.className = 'badge ' + (mode === 'Trunk' ? 'trunk' : mode === 'Normal' ? 'normal' : 'unset'); b.textContent = 'Mode: ' + (mode ? mode.toUpperCase() : 'not set'); }

function renderNets() {
  var tb = $('nets'); tb.innerHTML = '';
  S.nets.forEach(function (n, i) {
    var tr = document.createElement('tr');
    [['label', 'net'], ['vlan', 'vlan'], ['name', 'name'], ['ip', 'ip']].forEach(function (c) {
      var td = document.createElement('td'); td.className = c[1];
      var inp = document.createElement('input'); inp.value = n[c[0]] === undefined ? '' : n[c[0]]; inp.spellcheck = false;
      inp.oninput = function () { n[c[0]] = c[0] === 'vlan' ? inp.value.trim() : inp.value; validateCell(inp, c[0]); };
      validateCell(inp, c[0]);
      td.appendChild(inp); tr.appendChild(td);
    });
    var td = document.createElement('td'); var b = document.createElement('button'); b.className = 'icon'; b.textContent = '\\u2715'; b.title = 'Remove';
    b.onclick = function () { S.nets.splice(i, 1); renderNets(); }; td.appendChild(b); tr.appendChild(td);
    tb.appendChild(tr);
  });
}
function validateCell(inp, key) {
  var v = inp.value.trim(), bad = false;
  if (key === 'ip') bad = v !== '' && !validIp(v);
  if (key === 'vlan') bad = !/^\\d+$/.test(v) || +v > 4094;
  if (key === 'name') bad = v === '';
  inp.className = bad ? 'bad' : '';
}
function check() {
  var vl = {}, nm = {}, ips = {};
  if (!S.nets.length) return 'Add at least one network.';
  for (var i = 0; i < S.nets.length; i++) { var n = S.nets[i]; n.name = String(n.name || '').trim(); n.ip = String(n.ip || '').trim(); n.label = String(n.label || '').trim() || ('VLAN ' + n.vlan);
    if (!/^\\d+$/.test(String(n.vlan)) || +n.vlan > 4094) return n.label + ': VLAN must be 0-4094.';
    n.vlan = +n.vlan;
    if (vl[n.vlan]) return 'VLAN ' + n.vlan + ' is listed twice.'; vl[n.vlan] = 1;
    if (!n.name) return n.label + ': enter a name.';
    if (nm[n.name]) return "The name '" + n.name + "' is used twice."; nm[n.name] = 1;
    if (n.ip) { if (!validIp(n.ip)) return n.label + ": '" + n.ip + "' is not a valid IP."; if (ips[n.ip]) return 'The IP ' + n.ip + ' is used twice.'; ips[n.ip] = 1; } }
  return null;
}
function currentShow() { return S.shows[+$('show').value]; }
function fillPeople(want) {
  var sh = currentShow().obj, people = (sh.people || []).map(function (p) { return { v: p.name, t: p.name }; });
  people.push({ v: '(custom)', t: '(custom)' });
  if (!people.some(function (p) { return p.v === want; })) want = people[0].v;
  opt($('person'), people, want);
  $('notes').textContent = [sh['switch']].concat(sh.notes || []).filter(Boolean).join('   \\u00b7   ');
}
function fillNets() {
  var sh = currentShow().obj, who = $('person').value;
  var st = S.settings;
  if (st.networks && st.show === sh.show && st.person === who) { S.nets = JSON.parse(JSON.stringify(st.networks)); }
  else if (currentShow().embedded && who === currentShow().embedded.person) { S.nets = JSON.parse(JSON.stringify(currentShow().embedded.networks)); }
  else { var p = (sh.people || []).filter(function (x) { return x.name === who; })[0];
    S.nets = sh.networks.map(function (n) { return { label: n.label, vlan: n.vlan, name: n.name, ip: personIp(n, p) }; }); }
  renderNets();
}
function fillAdapters() {
  var items = S.adapters.map(function (a) { return { v: a.dev, t: a.label }; });
  if (!items.length) items = [{ v: '', t: 'No wired adapters found \\u2014 plug one in and click Refresh' }];
  var want = S.settings.adapter; if (!S.adapters.some(function (a) { return a.dev === want; })) want = items[0].v;
  opt($('adapter'), items, want);
}
function payload() {
  var a = S.adapters.filter(function (x) { return x.dev === $('adapter').value; })[0];
  return { show: currentShow().obj.show, showEntry: currentShow(), person: $('person').value, networks: S.nets, adapter: a ? a.dev : '', adapterPort: a ? a.port : '' };
}
function busy(on) { ['trunk','normal','status','export','saveShow','refresh'].forEach(function (id) { $(id).disabled = on; }); document.body.style.cursor = on ? 'wait' : ''; }
function run(action, data, msg) {
  busy(true); log(msg);
  setTimeout(function () { call(action, data).then(function (r) { busy(false); if (r.text) log(r.text); if (r.settings) { S.settings = r.settings; setBadge(r.settings.mode); } if (r.shows) { S.shows = r.shows; } }); }, 60);
}

$('show').onchange = function () { fillPeople(); fillNets(); };
$('person').onchange = function () { fillNets(); };
$('refresh').onclick = function () { call('adapters').then(function (r) { S.adapters = r.adapters; fillAdapters(); log('Adapters refreshed.'); }); };
$('add').onclick = function () { var used = S.nets.map(function (n) { return +n.vlan; }), v = 10; while (used.indexOf(v) >= 0) v += 10; S.nets.push({ label: 'New', vlan: String(v), name: '', ip: '' }); renderNets(); var ins = $('nets').querySelectorAll('tr:last-child input'); if (ins[0]) ins[0].focus(); };
$('trunk').onclick = function () { var e = check(); if (e) return log('\\u26a0 ' + e); var p = payload(); if (!p.adapter) return log('\\u26a0 Pick the adapter first.'); run('trunk', p, '\\u2014 Trunk mode on ' + p.adapter + ' (enter your Mac password)\\u2026'); };
$('normal').onclick = function () { var p = payload(); if (!p.adapter && !S.settings.adapter) return log('\\u26a0 Pick the adapter first.'); run('normal', p, '\\u2014 Normal mode (enter your Mac password)\\u2026'); };
$('status').onclick = function () { run('status', payload(), '\\u2014 Status'); };
$('saveShow').onclick = function () { var e = check(); if (e) return log('\\u26a0 ' + e); run('saveShow', payload(), '\\u2014 Save show file'); };
$('export').onclick = function () { var e = check(); if (e) return log('\\u26a0 ' + e); run('export', payload(), '\\u2014 Export scripts for ' + $('person').value); };

call('state').then(function (r) {
  S.shows = r.shows; S.settings = r.settings || {}; S.adapters = r.adapters; $('host').textContent = r.host || '';
  var idx = 0; S.shows.forEach(function (s, i) { if (S.settings.show && s.obj.show === S.settings.show) idx = i; });
  opt($('show'), S.shows.map(function (s, i) { return { v: String(i), t: s.title }; }), String(idx));
  fillPeople(S.settings.person); fillNets(); fillAdapters(); setBadge(S.settings.mode);
  log(S.adapters.length ? 'Ready. Pick the show, person and adapter, check the table, then click Trunk mode.' : 'No wired adapters found. Plug one in and click Refresh.');
});
</script>
</body></html>
`;
var webView = null;

// The bridge between the page and macOS. Registered inside showWindow (so errors show an alert).
// Protocols are optional: older/newer macOS may not have them loaded yet, and only the methods matter.
var BRIDGE_DEF = {
  name: 'TrunkToolBridge',
  methods: {
    'userContentController:didReceiveScriptMessage:': {
      types: ['void', ['id', 'id']],
      implementation: function (controller, message) {
        var msg = JSON.parse(ObjC.unwrap(message.body));
        var res;
        try { res = handle(msg); } catch (e) { res = { text: 'Error: ' + e.message }; }
        // Must be a real function: WebKit calls it when the page finishes, and a null callback crashes osascript
        webView.evaluateJavaScriptCompletionHandler('TT.reply(' + msg.id + ',' + JSON.stringify(res) + ')', function (result, error) {});
      }
    },
    'windowWillClose:': { types: ['void', ['id']], implementation: function () { $.NSApp.terminate(null); } }
  }
};
function registerBridge() {
  if ($.TrunkToolBridge && !$.TrunkToolBridge.isNil()) return;
  try { var d1 = JSON.parse(JSON.stringify({})); for (var k in BRIDGE_DEF) d1[k] = BRIDGE_DEF[k]; d1.protocols = ['WKScriptMessageHandler', 'NSWindowDelegate']; ObjC.registerSubclass(d1); }
  catch (e) { ObjC.registerSubclass(BRIDGE_DEF); }
}

function addMenu(menu, title, key, sel) {
  var it = $.NSMenuItem.alloc.initWithTitleActionKeyEquivalent(title, sel, key);
  menu.addItem(it);
}
function buildMenus() {
  var bar = $.NSMenu.alloc.init;
  var appItem = $.NSMenuItem.alloc.init; bar.addItem(appItem);
  var appMenu = $.NSMenu.alloc.init; addMenu(appMenu, 'Quit Trunk Tool', 'q', 'terminate:'); appItem.setSubmenu(appMenu);
  var editItem = $.NSMenuItem.alloc.init; bar.addItem(editItem);
  var edit = $.NSMenu.alloc.initWithTitle('Edit');
  addMenu(edit, 'Undo', 'z', 'undo:'); addMenu(edit, 'Cut', 'x', 'cut:'); addMenu(edit, 'Copy', 'c', 'copy:');
  addMenu(edit, 'Paste', 'v', 'paste:'); addMenu(edit, 'Select All', 'a', 'selectAll:');
  editItem.setSubmenu(edit);
  $.NSApp.setMainMenu(bar);
}

function showWindow() {
  var nsapp = $.NSApplication.sharedApplication;
  nsapp.setActivationPolicy(0);   // regular app (Dock icon, menus)
  buildMenus();
  var wk = $.WKWebView;   // makes sure WebKit is loaded
  registerBridge();
  var bridge = $.TrunkToolBridge.alloc.init;
  var config = $.WKWebViewConfiguration.alloc.init;
  config.userContentController.addScriptMessageHandlerName(bridge, 'tt');
  var rect = $.NSMakeRect(0, 0, 940, 760);
  var style = 1 | 2 | 4 | 8;   // titled, closable, miniaturizable, resizable
  var win = $.NSWindow.alloc.initWithContentRectStyleMaskBackingDefer(rect, style, 2, false);
  win.title = TITLE;
  win.minSize = $.NSMakeSize(820, 640);
  win.delegate = bridge;
  win.releasedWhenClosed = false;
  webView = $.WKWebView.alloc.initWithFrameConfiguration(rect, config);
  webView.autoresizingMask = 2 | 16;   // width + height sizable
  win.contentView = webView;
  webView.loadHTMLStringBaseURL(UI_HTML, $.NSURL.fileURLWithPath(TOOL_DIR + '/'));
  win.center;
  win.makeKeyAndOrderFront(null);
  nsapp.activateIgnoringOtherApps(true);
  nsapp.run;
}

function run(argv) {
  TOOL_DIR = (argv && argv[0]) ? argv[0] : parentDir(app.pathTo(this).toString());
  try { showWindow(); }
  catch (e) { app.displayAlert('Trunk Tool could not open its window', { message: String(e) + '\n\nPlease send this message to Dwain.' }); }
}
