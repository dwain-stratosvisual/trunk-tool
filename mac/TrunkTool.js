// =====================================================================================
//  TRUNK TOOL for macOS - VLAN trunk setup for any wired adapter
// =====================================================================================
//  Double-click TrunkTool.command (or the app made by Build_Mac_App.command).
//  Pick a show, a person and an adapter, check the names and IPs, then "Trunk mode".
//  "Normal mode" removes the VLANs and puts the adapter back on DHCP (internet).
// =====================================================================================
ObjC.import('Foundation');
var app = Application.currentApplication();
app.includeStandardAdditions = true;

var EMBEDDED = null;   // EMBEDDED-SHOW (exported scripts put a show and person here)

var TITLE = 'Trunk Tool';
var HOME = $.NSHomeDirectory().js;
var DATA_DIR = HOME + '/Library/Application Support/TrunkTool';
var SETTINGS = DATA_DIR + '/settings.json';
var TOOL_DIR = '';

// ---------- files ----------
function readText(p) { var s = $.NSString.stringWithContentsOfFileEncodingError(p, $.NSUTF8StringEncoding, null); return s.isNil() ? null : s.js; }
function writeText(p, t) { $(t).writeToFileAtomicallyEncodingError(p, true, $.NSUTF8StringEncoding, null); }
function exists(p) { return $.NSFileManager.defaultManager.fileExistsAtPath(p); }
function mkdirs(p) { $.NSFileManager.defaultManager.createDirectoryAtPathWithIntermediateDirectoriesAttributesError(p, true, $(), null); }
function listDir(p) { var a = $.NSFileManager.defaultManager.contentsOfDirectoryAtPathError(p, null); return a.isNil() ? [] : a.js.map(function (x) { return x.js; }); }
function readJson(p) { var t = readText(p); if (!t) return null; try { return JSON.parse(t.replace(/^\uFEFF/, '')); } catch (e) { return null; } }
function parentDir(p) { return p.replace(/\/[^\/]*\/?$/, ''); }
function sh(cmd) { try { return app.doShellScript(cmd); } catch (e) { return ''; } }
function q(s) { return "'" + String(s).replace(/'/g, "'\\''") + "'"; }

// ---------- dialogs ----------
function choose(prompt, items, def) {
  var r = app.chooseFromList(items, { withTitle: TITLE, withPrompt: prompt, defaultItems: [items.indexOf(def) >= 0 ? def : items[0]] });
  return r ? r[0] : null;
}
function ask(prompt, def) {
  try { return app.displayDialog(prompt, { defaultAnswer: def || '', withTitle: TITLE, buttons: ['Cancel', 'OK'], defaultButton: 'OK' }).textReturned.trim(); }
  catch (e) { return null; }
}
function info(text) { try { app.displayDialog(text, { withTitle: TITLE, buttons: ['OK'], defaultButton: 'OK' }); } catch (e) {} }
function confirm(text, yes) { try { return app.displayDialog(text, { withTitle: TITLE, buttons: ['Cancel', yes || 'OK'], defaultButton: yes || 'OK' }).buttonReturned !== 'Cancel'; } catch (e) { return false; } }
function validIp(ip) { var m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip); return !!m && [1, 2, 3, 4].every(function (i) { return +m[i] <= 255; }); }

// ---------- shows ----------
function showsDir() { return parentDir(TOOL_DIR) + '/shows'; }
function loadShows() {
  var list = [];
  if (EMBEDDED) list.push({ title: EMBEDDED.show + ' (built in)', path: null,
    obj: { show: EMBEDDED.show, 'switch': EMBEDDED['switch'], networks: EMBEDDED.networks, people: [{ name: EMBEDDED.person, host: 0, embedded: true }], notes: EMBEDDED.notes || [] } });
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
  sh('networksetup -listallhardwareports').split(/\r?\n/).forEach(function (l) {
    var m = /^Hardware Port: (.*)$/.exec(l); if (m) { port = m[1]; return; }
    m = /^Device: (en\d+)$/.exec(l);
    if (m && port && !/Wi-Fi|Bluetooth|Thunderbolt Bridge|^Thunderbolt \d/.test(port)) {
      var ifc = sh('ifconfig ' + m[1] + ' 2>/dev/null');
      var up = /status: active/.test(ifc);
      var sp = (/media: autoselect \(([^ <)]*)/.exec(ifc) || [])[1] || '';
      out.push({ dev: m[1], port: port, label: port + ' (' + m[1] + ') - ' + (up ? 'connected ' + sp : 'not connected'), up: up });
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
  try { return app.doShellScript('/bin/bash ' + q(f) + ' 2>&1; rm -f ' + q(f), { administratorPrivileges: true }); }
  catch (e) { sh('rm -f ' + q(f)); return 'Cancelled or failed: ' + e.message; }
}

// ---------- trunk / normal ----------
function trunk(s) {
  var tags = s.networks.filter(function (n) { return +n.vlan > 0; }).map(function (n) { return n.vlan; });
  var old = (s.lastTags || []).concat(tags);
  var L = ['remove_tags ' + q(old.join(' '))];
  s.networks.filter(function (n) { return +n.vlan > 0; }).forEach(function (n) {
    var name = (n.name && n.name !== '-') ? n.name : n.label;
    L.push('echo "VLAN ' + n.vlan + ' ' + name.replace(/"/g, '') + ' -> ' + (n.ip || 'no IP') + '"');
    L.push('networksetup -createVLAN ' + q(name) + ' ' + q(s.adapter) + ' ' + n.vlan);
    L.push('d=$(vlan_dev ' + q(name) + '); svc=$(svc_for_dev "$d")');
    L.push('[ -z "$svc" ] && { networksetup -createnetworkservice ' + q(name) + ' "$d"; svc=' + q(name) + '; }');
    L.push('[ "$svc" != ' + q(name) + ' ] && networksetup -renamenetworkservice "$svc" ' + q(name) + ' && svc=' + q(name));
    L.push(n.ip ? 'networksetup -setmanual "$svc" ' + q(n.ip) + ' 255.255.255.0' : 'networksetup -setv4off "$svc"');
  });
  var u = s.networks.filter(function (n) { return +n.vlan === 0; })[0];
  L.push('base=$(svc_for_dev ' + q(s.adapter) + ')');
  if (u) {
    if (u.name && u.name !== '-') L.push('[ -n "$base" ] && [ "$base" != ' + q(u.name) + ' ] && networksetup -renamenetworkservice "$base" ' + q(u.name) + ' && base=' + q(u.name));
    L.push('echo "Untagged ' + (u.name || '').replace(/"/g, '') + ' -> ' + (u.ip || 'no IP') + '"');
    L.push(u.ip ? '[ -n "$base" ] && networksetup -setmanual "$base" ' + q(u.ip) + ' 255.255.255.0' : '[ -n "$base" ] && networksetup -setv4off "$base"');
  } else L.push('[ -n "$base" ] && networksetup -setv4off "$base"');
  L.push('sleep 2; echo; echo "Done."');
  var out = runAdmin(L.join('\n'));
  s.lastTags = tags; s.mode = 'Trunk'; saveSettings(s);
  return out;
}
function normal(s) {
  var tags = (s.lastTags || []).concat(s.networks.filter(function (n) { return +n.vlan > 0; }).map(function (n) { return n.vlan; }));
  var L = ['remove_tags ' + q(tags.join(' ')),
    'base=$(svc_for_dev ' + q(s.adapter) + ')',
    '[ -n "$base" ] && [ "$base" != ' + q(s.adapterPort) + ' ] && networksetup -renamenetworkservice "$base" ' + q(s.adapterPort) + ' && base=' + q(s.adapterPort),
    '[ -n "$base" ] && networksetup -setdhcp "$base" && echo "$base is a normal adapter again (DHCP)."'];
  var out = runAdmin(L.join('\n'));
  s.mode = 'Normal'; saveSettings(s);
  return out;
}
function status(s) {
  var lines = ['Mode: ' + (s.mode || 'not set') + '    Adapter: ' + s.adapter + ' (' + s.adapterPort + ')', ''];
  var ifc = sh('ifconfig ' + s.adapter + ' 2>/dev/null');
  lines.push('Link: ' + (/status: active/.test(ifc) ? 'connected ' + ((/media: autoselect \(([^ <)]*)/.exec(ifc) || [])[1] || '') : 'NO LINK'));
  s.networks.forEach(function (n) {
    var dev = +n.vlan === 0 ? s.adapter : sh('networksetup -listVLANs | awk -v n=' + q(n.name) + ' \'/User Defined Name:/{sub(/.*Name: /,""); c=($0==n)} c && /Port\\):/{print $NF; exit}\'');
    var ip = dev ? sh('ifconfig ' + dev + ' 2>/dev/null | awk \'/inet /{print $2; exit}\'') : '';
    lines.push((+n.vlan ? 'VLAN ' + n.vlan : 'untagged') + '   ' + n.name + '   ' + (dev || '-') + '   ' + (ip || '-'));
  });
  info(lines.join('\n'));
}

// ---------- settings ----------
function loadSettings() { return readJson(SETTINGS); }
function saveSettings(s) { mkdirs(DATA_DIR); writeText(SETTINGS, JSON.stringify(s, null, 2)); }

// ---------- edit ----------
function editNetworks(nets) {
  while (true) {
    var items = nets.map(function (n, i) { return (i + 1) + '. ' + n.label + ' | ' + (+n.vlan ? 'VLAN ' + n.vlan : 'untagged') + ' | ' + n.name + ' | ' + (n.ip || 'no IP'); });
    items.push('+ Add a VLAN'); items.push('Done');
    var c = choose('Pick a network to change. Mask is always 255.255.255.0.', items, 'Done');
    if (!c || c === 'Done') return nets;
    if (c === '+ Add a VLAN') { nets.push({ label: 'New', vlan: '', name: '', ip: '' }); c = nets.length + '. '; }
    var n = nets[parseInt(c, 10) - 1];
    var what = choose(n.label + ' - what do you want to change?', ['Name: ' + n.name, 'IP: ' + (n.ip || 'no IP'), 'VLAN: ' + n.vlan, 'Network label: ' + n.label, 'Remove this network', 'Back'], 'Name: ' + n.name);
    if (!what || what === 'Back') continue;
    if (what.indexOf('Name') === 0) { var v = ask('Name (shows in System Settings > Network):', n.name); if (v) n.name = v; }
    else if (what.indexOf('IP') === 0) { while (true) { var ip = ask('IP address (leave empty for no IP):', n.ip); if (ip === null) break; if (ip === '' || validIp(ip)) { n.ip = ip; break; } info("'" + ip + "' is not a valid IP address."); } }
    else if (what.indexOf('VLAN') === 0) { while (true) { var t = ask('VLAN number (0 = untagged, 1-4094):', String(n.vlan)); if (t === null) break; if (/^\d+$/.test(t) && +t <= 4094 && !nets.some(function (x) { return x !== n && +x.vlan === +t; })) { n.vlan = +t; break; } info('Use a number 0-4094 that is not already used.'); } }
    else if (what.indexOf('Network label') === 0) { var l = ask('Label:', n.label); if (l) n.label = l; }
    else if (what.indexOf('Remove') === 0) { nets.splice(nets.indexOf(n), 1); }
  }
}
function checkNetworks(nets) {
  var seen = {}, names = {}, ips = {};
  for (var i = 0; i < nets.length; i++) {
    var n = nets[i];
    if (!/^\d+$/.test(String(n.vlan))) return n.label + ': VLAN must be a number.';
    if (seen[n.vlan]) return 'VLAN ' + n.vlan + ' is listed twice.'; seen[n.vlan] = 1;
    if (!n.name) return n.label + ': enter a name.';
    if (names[n.name]) return "The name '" + n.name + "' is used twice."; names[n.name] = 1;
    if (n.ip) { if (!validIp(n.ip)) return n.label + ": '" + n.ip + "' is not a valid IP."; if (ips[n.ip]) return 'The IP ' + n.ip + ' is used twice.'; ips[n.ip] = 1; }
  }
  return nets.length ? null : 'Add at least one network.';
}

// ---------- export ----------
function exportScripts(show, person, nets) {
  var dest;
  try { dest = app.chooseFolder({ withPrompt: 'Where should the scripts for ' + person + ' go?' }).toString(); } catch (e) { return; }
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
}
function saveShow(entry, nets) {
  var o = JSON.parse(JSON.stringify(entry.obj));
  o.networks = nets.map(function (n) { return { label: n.label, vlan: +n.vlan, subnet: n.ip ? n.ip.split('.').slice(0, 3).join('.') + '.0/24' : '', name: n.name }; });
  var name = ask('Save show file as (in the shows folder):', entry.path ? entry.path.split('/').pop() : o.show.toLowerCase().replace(/[^a-z0-9]+/g, '-') + '.json');
  if (!name) return;
  if (!/\.json$/i.test(name)) name += '.json';
  mkdirs(showsDir()); writeText(showsDir() + '/' + name, JSON.stringify(o, null, 2));
  info('Saved ' + showsDir() + '/' + name + '\n\nIPs are saved as subnets; each person\'s last number comes from "people" in the file.');
}

// =====================================================================================
//  MAIN MENU
// =====================================================================================
function run(argv) {
  TOOL_DIR = (argv && argv[0]) ? argv[0] : parentDir(app.pathTo(this).toString());
  var shows = loadShows(), s = loadSettings() || {};
  var idx = 0; shows.forEach(function (x, i) { if (s.show && x.obj.show === s.show) idx = i; });
  var entry = shows[idx];
  var person = s.person && s.show === entry.obj.show ? s.person : ((entry.obj.people || [])[0] || {}).name || '(custom)';
  var nets = (s.networks && s.show === entry.obj.show && s.person === person) ? s.networks : networksFor(entry.obj, person);
  var ads = adapters(), ad = ads.filter(function (a) { return a.dev === s.adapter; })[0] || ads[0];

  while (true) {
    var menu = [
      'Trunk mode (apply VLANs)',
      'Normal mode (plain adapter / internet)',
      'Show:     ' + entry.obj.show,
      'Person:   ' + person,
      'Adapter:  ' + (ad ? ad.label : 'none found'),
      'Names and IPs:  ' + nets.map(function (n) { return n.name + ' ' + (n.ip || '-'); }).join(',  '),
      'Status',
      'Save show file...',
      'Export Windows + Mac scripts...',
      'Quit'];
    var c = choose('Mode now: ' + (s.mode || 'not set') + '.  Pick an action:', menu, menu[0]);
    if (!c || c === 'Quit') return;
    if (c.indexOf('Show:') === 0) {
      var t = choose('Pick the show:', shows.map(function (x) { return x.title; }), entry.title); if (!t) continue;
      entry = shows.filter(function (x) { return x.title === t; })[0];
      person = ((entry.obj.people || [])[0] || {}).name || '(custom)'; nets = networksFor(entry.obj, person);
    } else if (c.indexOf('Person:') === 0) {
      var pl = (entry.obj.people || []).map(function (p) { return p.name; }).concat(['(custom)']);
      var p = choose('Who is this computer for? (sets the IPs)', pl, person); if (!p) continue;
      person = p; nets = networksFor(entry.obj, person);
    } else if (c.indexOf('Adapter:') === 0) {
      ads = adapters(); if (!ads.length) { info('No wired adapters found. Plug one in and try again.'); continue; }
      var a = choose('Pick the adapter plugged into the trunk port:', ads.map(function (x) { return x.label; }), ad ? ad.label : null); if (!a) continue;
      ad = ads.filter(function (x) { return x.label === a; })[0];
    } else if (c.indexOf('Names and IPs') === 0) {
      nets = editNetworks(nets);
    } else if (c === 'Status') {
      if (!s.adapter) { info('Nothing applied yet.'); continue; } status(s);
    } else if (c === 'Save show file...') {
      var e1 = checkNetworks(nets); if (e1) { info(e1); continue; } saveShow(entry, nets); shows = loadShows();
    } else if (c.indexOf('Export') === 0) {
      var e2 = checkNetworks(nets); if (e2) { info(e2); continue; } exportScripts(entry.obj, person, nets);
    } else if (c.indexOf('Trunk mode') === 0) {
      var e3 = checkNetworks(nets); if (e3) { info(e3); continue; }
      if (!ad) { info('Pick the adapter first.'); continue; }
      var summary = nets.map(function (n) { return (+n.vlan ? 'VLAN ' + n.vlan : 'untagged') + '   ' + n.name + '   ' + (n.ip ? n.ip + '/24' : 'no IP'); }).join('\n');
      if (!confirm('Apply on ' + ad.label + ':\n\n' + summary + '\n\nNo router on any of them - internet stays on Wi-Fi.', 'Apply')) continue;
      s.show = entry.obj.show; s.person = person; s.networks = nets; s.adapter = ad.dev; s.adapterPort = ad.port;
      info(trunk(s));
    } else if (c.indexOf('Normal mode') === 0) {
      if (!s.adapter) { if (!ad) continue; s.adapter = ad.dev; s.adapterPort = ad.port; s.networks = nets; }
      if (!confirm('Remove the VLANs and put ' + s.adapter + ' back on DHCP?\n\nYour show settings are kept - choose Trunk mode to bring the VLANs back.', 'Normal mode')) continue;
      info(normal(s));
    }
  }
}
