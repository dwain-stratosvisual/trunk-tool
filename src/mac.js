// =====================================================================================
//  TRUNK TOOL for macOS
//  Runs as "Trunk Tool.app" (built by GitHub Actions) or from mac/TrunkTool.command.
//  The window is src/ui.html (built into this file as UI_HTML).
// =====================================================================================
ObjC.import('Foundation');
ObjC.import('AppKit');
ObjC.import('WebKit');
var app = Application.currentApplication();
app.includeStandardAdditions = true;

var VERSION = '__VERSION__';
var HOME = $.NSHomeDirectory().js;
var DATA_DIR = HOME + '/Library/Application Support/TrunkTool';
var SETTINGS = DATA_DIR + '/settings.json';
var SHOWS_DIR = HOME + '/Documents/Trunk Tool/Shows';
var BUNDLED_SHOWS = '';   // shows that ship with the tool (copied into SHOWS_DIR the first time)

// ---------- files and shell ----------
function appLog(m) { try { mkdirs(DATA_DIR); var f = DATA_DIR + '/app.log'; writeText(f, (readText(f) || '').slice(-20000) + new Date().toISOString() + '  ' + m + '\n'); } catch (e) { } }
function readText(p) { var s = $.NSString.stringWithContentsOfFileEncodingError(p, $.NSUTF8StringEncoding, null); return s.isNil() ? null : s.js; }
function writeText(p, t) { return $(t).writeToFileAtomicallyEncodingError(p, true, $.NSUTF8StringEncoding, null); }
function exists(p) { return $.NSFileManager.defaultManager.fileExistsAtPath(p); }
function mkdirs(p) { $.NSFileManager.defaultManager.createDirectoryAtPathWithIntermediateDirectoriesAttributesError(p, true, $(), null); }
function listDir(p) { var a = $.NSFileManager.defaultManager.contentsOfDirectoryAtPathError(p, null); return a.isNil() ? [] : a.js.map(function (x) { return x.js; }); }
function readJson(p) { var t = readText(p); if (!t) return null; try { return JSON.parse(t.replace(/^\uFEFF/, '')); } catch (e) { return null; } }
function parentDir(p) { return p.replace(/\/[^\/]*\/?$/, ''); }
function sh(cmd) { try { return app.doShellScript(cmd).replace(/\r/g, '\n'); } catch (e) { return ''; } }   // doShellScript uses \r line endings
function q(s) { return "'" + String(s).replace(/'/g, "'\\''") + "'"; }
function safeFile(f) { f = String(f || 'show.json').split('/').pop().replace(/[^A-Za-z0-9 ._-]/g, '-'); return /\.json$/i.test(f) ? f : f + '.json'; }

// ---------- shows ----------
function seedShows() {
  mkdirs(SHOWS_DIR);
  if (!BUNDLED_SHOWS) return;
  listDir(BUNDLED_SHOWS).forEach(function (f) {
    if (/\.json$/i.test(f) && f[0] !== '_' && !exists(SHOWS_DIR + '/' + f)) writeText(SHOWS_DIR + '/' + f, readText(BUNDLED_SHOWS + '/' + f));
  });
}
function loadShows() {
  return listDir(SHOWS_DIR).filter(function (f) { return /\.json$/i.test(f) && f[0] !== '_'; }).sort().map(function (f) {
    var o = readJson(SHOWS_DIR + '/' + f); return (o && o.networks) ? { file: f, obj: o } : null;
  }).filter(Boolean);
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
      var sp = (/media: autoselect \(([^ <)]*)/.exec(ifc) || [])[1] || '';
      sp = sp.replace(/^(\d+)Gbase.*/, '$1 Gb/s').replace(/^(\d+)base.*/, '$1 Mb/s').replace(/^1000 Mb\/s$/, '1 Gb/s');
      out.push({ dev: m[1], port: port + ' (' + m[1] + ')', portName: port, up: /status: active/.test(ifc), speed: sp });
    }
  });
  return out.sort(function (a, b) { return (b.up ? 1 : 0) - (a.up ? 1 : 0); });
}

// ---------- admin shell ----------
var SH_HELPERS = [
  'svc_for_dev() { networksetup -listnetworkserviceorder | awk -v d="$1" \'/^\\([0-9*]+\\) /{n=$0; sub(/^\\([0-9*]+\\) /,"",n)} index($0,"Device: " d ")"){print n; exit}\'; }',
  'vlan_dev() { networksetup -listVLANs | awk -v n="$1" \'/User Defined Name:/{sub(/.*Name: /,""); c=($0==n)} c && /Port\\):/{print $NF; exit}\'; }',
  'remove_tags() { networksetup -listVLANs | awk \'/User Defined Name:/{sub(/.*Name: /,""); n=$0} /Parent Device:/{p=$NF} /^Tag:/{print n"|"p"|"$NF}\' | sort -u | while IFS="|" read -r n p t; do case " $1 " in *" $t "*) echo "Removing VLAN $t ($n on $p)"; networksetup -deleteVLAN "$n" "$p" "$t";; esac; done; }'
].join('\n');
// Background admin job: asks for the password, then runs while the window reads its progress
var JOBS = {}, jobSeq = 0;
function startAdminJob(script, finish) {
  var id = 'j' + Date.now() + '_' + (++jobSeq);
  var f = '/tmp/trunktool_' + id + '.sh', log = '/tmp/trunktool_' + id + '.log';
  writeText(f, '#!/bin/bash\n' + SH_HELPERS + '\ntrap \'echo "@@DONE $?"\' EXIT\n' + script + '\n');
  writeText(log, '');   // owned by you, so it can be cleaned up afterwards
  try { app.doShellScript('/bin/bash ' + q(f) + ' >> ' + q(log) + ' 2>&1 &', { administratorPrivileges: true, withPrompt: 'Trunk Tool wants to change your network settings.' }); }
  catch (e) { sh('rm -f ' + q(f) + ' ' + q(log)); return { ok: false, text: 'Cancelled or failed: ' + e.message, error: /cancel/i.test(e.message) ? 'Cancelled' : 'Failed - see Activity' }; }
  JOBS[id] = { script: f, log: log, finish: finish, started: Date.now() };
  return { job: id };
}
function jobStatus(id) {
  var j = JOBS[id]; if (!j) return { done: true, ok: false, error: 'That job is gone' };
  var lines = (readText(j.log) || '').split('\n'), pct = 0, step = '', text = [], done = null;
  lines.forEach(function (l) {
    var m = /^@@P (\d+) (.*)$/.exec(l); if (m) { pct = +m[1]; step = m[2]; return; }
    m = /^@@DONE (\d+)/.exec(l); if (m) { done = +m[1]; return; }
    if (l.trim()) text.push(l);
  });
  if (done === null && Date.now() - j.started < 5 * 60 * 1000) return { done: false, pct: pct, step: step };
  delete JOBS[id]; sh('rm -f ' + q(j.script) + ' ' + q(j.log));
  var ok = done === 0, r = { done: true, ok: ok, text: text.join('\n') || (ok ? '' : 'Timed out'), error: ok ? null : 'Failed - see Activity' };
  var s2 = j.finish(ok); if (s2) r.settings = s2;
  return r;
}

// ---------- rack monitor: ping in the background, the window reads the results ----------
function pingStart(ips) {
  ips = (ips || []).filter(function (ip) { return /^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(ip); });
  var id = 'p' + Date.now() + '_' + (++jobSeq), out = '/tmp/trunktool_' + id + '.ping', f = '/tmp/trunktool_' + id + '.sh';
  writeText(f, ': > ' + q(out + '.tmp') + '\n' +
    (ips.length ? 'for ip in ' + ips.join(' ') + '; do ( t=$(/sbin/ping -n -q -c 1 -t 1 "$ip" 2>/dev/null | awk -F/ \'/round-trip/{print $5}\'); echo "$ip ${t:--}" >> ' + q(out + '.tmp') + ' ) & done; wait\n' : '') +
    'mv ' + q(out + '.tmp') + ' ' + q(out) + '; rm -f ' + q(f) + '\n');
  sh('/bin/bash ' + q(f) + ' >/dev/null 2>&1 &');
  return { job: id };
}
function localAddrs() {
  return sh("/sbin/ifconfig | awk '/^[a-z]/{n=$1} /inet /{print n, $2, $4}'").split('\n').map(function (l) {
    var p = l.trim().split(/\s+/); if (p.length < 3) return null;
    var m = parseInt(p[2], 16), bits = 0; for (var i = 0; i < 32; i++) if ((m >>> i) & 1) bits++;
    return { name: p[0].replace(/:$/, ''), ip: p[1], prefix: bits };
  }).filter(Boolean);
}
function pingRead(id) {
  if (!/^p[\d_]+$/.test(String(id))) return { done: true, results: {} };
  var out = '/tmp/trunktool_' + id + '.ping', t = readText(out);
  if (t === null) return { done: false };
  sh('rm -f ' + q(out));
  var res = {};
  t.split('\n').forEach(function (l) { var p = l.trim().split(' '); if (p.length === 2) res[p[0]] = p[1] === '-' ? null : +p[1]; });
  return { done: true, results: res, local: localAddrs() };
}

// ---------- uplink: each server's share mounted into its own folder ----------
var LINKS = HOME + '/Trunk Tool Links', KC = 'Trunk Tool Uplink';
var LINK_SH = [
  'T() { s=$1; shift; perl -e \'alarm shift; exec @ARGV\' "$s" "$@"; }',
  'E() { printf %s "$1" | perl -pe \'s/([^A-Za-z0-9._~-])/sprintf("%%%02X",ord($1))/ge\'; }',
  'P() { m=$(printf %s "$5" | tr "|\\n\\r" "   " | cut -c1-160); echo "R|$1|$2|$3|$4|$m" >> "$OUT.tmp"; }',
  // W secs cmd...: run in the background and stop waiting after secs (a dead SMB mount can hang df/umount for minutes)
  'W() { s=$1; shift; f="$OUT.w$$.$RANDOM"; "$@" > "$f" 2>&1 & p=$!; i=0; while kill -0 $p 2>/dev/null && [ $i -lt $((s*5)) ]; do sleep 0.2; i=$((i+1)); done; kill -9 $p 2>/dev/null; cat "$f"; rm -f "$f"; }',
  'SZ() { W 6 /bin/df -k "$1" | awk \'NR==2 && $2 ~ /^[0-9]+$/ {print $2, $4}\'; }',
  // FIND ip share mp: where this share is already mounted, other than mp (an old server name, or Finder / Cmd-K)
  'FIND() { /sbin/mount | IP="$1" SH="$2" MP="$3" perl -ne \'next unless m{^//(?:[^@/]*@)?([^/ ]+)/(\\S+) on (.+) \\(smbfs}; ($h,$s,$p)=($1,$2,$3); $s=~s/%([0-9A-Fa-f]{2})/chr hex $1/ge; if (lc $h eq lc $ENV{IP} && lc $s eq lc $ENV{SH} && $p ne $ENV{MP}) { print "$p\\n"; exit }\'; }',
  'HOST() { /sbin/mount | grep -F " on $1 (smbfs" | head -1 | sed -E \'s#^//([^@/]*@)?([^/]+)/.*#\\2#\'; }',   // which server a mount points at
  'ISKEY() { printf "%s\\n" "$KEYS" | grep -qxF "$1"; }',
  'one() {',
  '  key=$1 ip=$2 share=$3 user=$4 auto=$5 op=$6 mp="$ROOT/$1"',
  '  m=0; /sbin/mount | grep -qF " on $mp (smbfs" && m=1',
  '  r=0; T 3 /usr/bin/nc -z -G 2 "$ip" 445 >/dev/null 2>&1 && r=1',
  // the server is now linked through another network (new IP): drop the old mount and link again
  '  if [ $m = 1 ] && [ "$(HOST "$mp")" != "$ip" ]; then W 8 /sbin/umount "$mp" >/dev/null; /sbin/mount | grep -qF " on $mp (smbfs" && W 8 /usr/sbin/diskutil unmount force "$mp" >/dev/null; m=0; fi',
  // linked to a mount made elsewhere: only the shortcut is ours, never unmount someone else\'s mount
  '  if [ -L "$mp" ]; then',
  '    t=$(readlink "$mp")',
  '    if [ "$op" != unlink ] && /sbin/mount | grep -qF " on $t (smbfs" && [ "$(HOST "$t")" = "$ip" ]; then',
  '      [ $r = 0 ] && { P "$key" stale "" "" "mounted, but $ip is not answering on port 445"; return; }',
  '      sz=$(SZ "$mp"); if [ -n "$sz" ]; then set -- $sz; P "$key" linked "$2" "$1"; return; fi',
  '    fi',
  '    rm -f "$mp"; [ "$op" = unlink ] && { [ $r = 1 ] && P "$key" ready || P "$key" offline; return; }',
  '  fi',
  '  if [ "$op" = unlink ]; then',
  '    [ $m = 1 ] && { W 8 /sbin/umount "$mp" >/dev/null; /sbin/mount | grep -qF " on $mp (smbfs" && W 8 /usr/sbin/diskutil unmount force "$mp" >/dev/null; }',
  '    rmdir "$mp" 2>/dev/null; [ $r = 1 ] && P "$key" ready || P "$key" offline; return; fi',
  '  if [ $m = 1 ]; then',
  '    [ $r = 0 ] && { P "$key" stale "" "" "mounted, but $ip is not answering on port 445"; return; }',
  '    sz=$(SZ "$mp"); if [ -n "$sz" ]; then set -- $sz; P "$key" linked "$2" "$1"; return; fi',
  '    W 8 /sbin/umount -f "$mp" >/dev/null; /sbin/mount | grep -qF " on $mp (smbfs" && W 8 /usr/sbin/diskutil unmount force "$mp" >/dev/null; m=0',   // stale mount: drop it and link again
  '  fi',
  '  [ $r = 0 ] && { P "$key" offline "" "" "$ip is not reachable on port 445"; return; }',
  '  if [ "$op" = status ] || { [ "$op" = poll ] && [ "$auto" != 1 ]; }; then P "$key" ready; return; fi',
  '  o=$(FIND "$ip" "$share" "$mp")',
  '  if [ -n "$o" ]; then b=${o#"$ROOT"/}',
  '    if [ "$b" != "$o" ] && [ "${b#*/}" = "$b" ] && ! ISKEY "$b"; then',   // left behind by a rename: move it to the new name
  '      W 8 /sbin/umount "$o" >/dev/null; /sbin/mount | grep -qF " on $o (smbfs" && W 8 /usr/sbin/diskutil unmount force "$o" >/dev/null; rmdir "$o" 2>/dev/null',
  '    else',   // mounted by Finder / Cmd-K (or another server card): point this folder at it
  '      rmdir "$mp" 2>/dev/null; ln -s "$o" "$mp" && { sz=$(SZ "$mp"); set -- $sz; P "$key" linked "$2" "$1"; return; }',
  '    fi',
  '  fi',
  '  mkdir -p "$mp"',
  '  pw=$(/usr/bin/security find-generic-password -s "' + 'Trunk Tool Uplink' + '" -a "$user@$ip/$share" -w 2>/dev/null)',
  '  u=${user:-GUEST}; url="//$(E "$u"):$(E "$pw")@$ip/$(E "$share")"',
  '  err=$(T 25 /sbin/mount_smbfs -N "$url" "$mp" 2>&1)',
  '  if /sbin/mount | grep -qF " on $mp (smbfs"; then sz=$(SZ "$mp"); set -- $sz; P "$key" linked "$2" "$1"; else rmdir "$mp" 2>/dev/null; P "$key" failed "" "" "${err:-mount failed}"; fi',
  '}'
].join('\n');
function linkStart(op, servers) {
  op = ({ status: 1, poll: 1, link: 1, unlink: 1 })[op] ? op : 'status';
  var id = 'l' + Date.now() + '_' + (++jobSeq), out = '/tmp/trunktool_' + id + '.link', f = '/tmp/trunktool_' + id + '.sh';
  mkdirs(LINKS);
  var lines = (servers || []).filter(function (x) { return x && /^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(x.ip) && x.key; }).map(function (x) {
    var key = String(x.key).replace(/[^A-Za-z0-9 ._-]/g, '-').replace(/^[ .]+/, '').slice(0, 60) || 'server';
    return 'one ' + [key, x.ip, x.share || 'd3 Projects', x.user || '', x.auto ? '1' : '0', op].map(q).join(' ') + ' &';
  });
  var keys = (servers || []).map(function (x) { return String(x.key || '').replace(/[^A-Za-z0-9 ._-]/g, '-').replace(/^[ .]+/, '').slice(0, 60); }).join('\n');
  writeText(f, 'OUT=' + q(out) + '\nROOT=' + q(LINKS) + '\nKEYS=' + q(keys) + '\n' + LINK_SH + '\n: > "$OUT.tmp"\n' + lines.join('\n') + '\nwait\nmv "$OUT.tmp" "$OUT"; rm -f ' + q(f) + '\n');
  sh('/bin/bash ' + q(f) + ' >/dev/null 2>&1 &');
  return { job: id, root: LINKS };
}
function linkRead(id) {
  if (!/^l[\d_]+$/.test(String(id))) return { done: true, results: {} };
  var out = '/tmp/trunktool_' + id + '.link', t = readText(out);
  if (t === null) return { done: false };
  sh('rm -f ' + q(out));
  var res = {};
  t.split('\n').forEach(function (l) {
    var p = l.split('|'); if (p[0] !== 'R' || p.length < 6) return;
    res[p[1]] = { state: p[2], free: p[3] ? +p[3] : null, total: p[4] ? +p[4] : null, msg: p.slice(5).join('|').trim() };
  });
  return { done: true, results: res, root: LINKS };
}

// ---------- dante: a plain (untagged) adapter switched between DHCP and a fixed IP ----------
function hexMask(h) { var m = parseInt(h, 16); return [24, 16, 8, 0].map(function (b) { return (m >>> b) & 255; }).join('.'); }
function danteInfo(dev) {
  if (!/^en\d+$/.test(String(dev))) return { ok: false, error: 'Pick the Dante adapter.' };
  var t = sh(SH_HELPERS + '\ns=$(svc_for_dev ' + q(dev) + '); echo "SVC:$s"; [ -n "$s" ] && networksetup -getinfo "$s"; echo "@@IF"; ifconfig ' + q(dev) + ' 2>/dev/null; echo "@@RT"; ipconfig getoption ' + q(dev) + ' router 2>/dev/null; exit 0');   // no router (self-assigned) exits non-zero, which would throw away everything above
  var svc = (/^SVC:(.*)$/m.exec(t) || [])[1] || '', info = t.split('@@IF')[0], ifc = (t.split('@@IF')[1] || '').split('@@RT')[0], rt = (t.split('@@RT')[1] || '').trim();
  var inet = /inet (\d+\.\d+\.\d+\.\d+) netmask 0x([0-9a-f]+)/.exec(ifc);
  var sp = (/media: autoselect \(([^ <)]*)/.exec(ifc) || [])[1] || '';
  sp = sp.replace(/^(\d+)Gbase.*/, '$1 Gb/s').replace(/^(\d+)base.*/, '$1 Mb/s').replace(/^1000 Mb\/s$/, '1 Gb/s');
  var g = function (k) { var m = new RegExp('^' + k + ': (.*)$', 'm').exec(info); return m && m[1] !== 'none' ? m[1].trim() : ''; };
  return { ok: true, service: svc, mode: /DHCP Configuration/.test(info) ? 'dhcp' : /Manual Configuration/.test(info) ? 'manual' : svc ? 'off' : 'none',
    ip: inet ? inet[1] : '', mask: inet ? hexMask(inet[2]) : '', router: g('Router') || (/^\d+\.\d+\.\d+\.\d+$/.test(rt) ? rt : ''),
    cfgIp: g('IP address'), cfgMask: g('Subnet mask'), up: /status: active/.test(ifc), speed: sp };
}
function danteSet(d) {
  var dev = String(d.adapter || ''), ipRe = /^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/;
  if (!/^en\d+$/.test(dev)) return { ok: false, error: 'Pick the Dante adapter.' };
  if (d.mode === 'manual' && (!ipRe.test(d.ip) || !ipRe.test(d.mask) || (d.router && !ipRe.test(d.router)))) return { ok: false, error: 'Check the IP, mask and router.' };
  var L = ['echo "@@P 20 Finding the network service"', 's=$(svc_for_dev ' + q(dev) + ')',
    '[ -z "$s" ] && { networksetup -createnetworkservice ' + q('Dante') + ' ' + q(dev) + '; s=' + q('Dante') + '; }'];
  if (d.mode === 'dhcp') L.push('echo "@@P 60 DHCP"', 'networksetup -setdhcp "$s"', 'echo "Dante adapter ' + dev + ' -> DHCP"');
  else L.push('echo "@@P 60 ' + d.ip + '"', 'networksetup -setmanual "$s" ' + q(d.ip) + ' ' + q(d.mask) + (d.router ? ' ' + q(d.router) : ''), 'echo "Dante adapter ' + dev + ' -> ' + d.ip + ' / ' + d.mask + (d.router ? ' via ' + d.router : '') + '"');
  L.push('echo "@@P 100 Done"');
  return startAdminJob(L.join('\n'), function () { return null; });
}

// ---------- settings ----------
function loadSettings() { return readJson(SETTINGS) || {}; }
function saveSettings(s) { mkdirs(DATA_DIR); writeText(SETTINGS, JSON.stringify(s, null, 2)); }

// ---------- trunk / normal / status ----------
function clean(t) { return String(t).replace(/["$`\\]/g, ''); }
// Jumbo: MTU = the switch's largest frame minus the Ethernet header (14) and the VLAN tag (4); Mac adapters top out at 9000
function netMtu(s, n) {
  var pf = s.perf; if (!pf || !pf.jumbo) return 1500;
  var want = (pf.nets || []).map(function (l) { return String(l).trim().toLowerCase(); });
  if (want.indexOf(String(n.label || '').trim().toLowerCase()) < 0) return 1500;
  var f = +pf.frame; if (!(f >= 1518 && f <= 16128)) f = 9014;
  return Math.max(1500, Math.min(9000, f - 14 - (+n.vlan > 0 ? 4 : 0)));
}
function trunk(s) {
  var tagged = s.networks.filter(function (n) { return +n.vlan > 0; });
  var tags = tagged.map(function (n) { return +n.vlan; });
  var L = ['echo "@@P 6 Removing old VLANs"', 'remove_tags ' + q((s.lastTags || []).concat(tags).join(' '))], k = 0;
  var jumbo = s.networks.some(function (n) { return netMtu(s, n) > 1500; });
  if (jumbo || s.jumboSet) {   // the parent carries the biggest tagged frame, so it gets the largest MTU it allows
    L.push('echo "@@P 10 ' + (jumbo ? 'Jumbo frames' : 'Standard frames') + '"', 'networksetup -setMTU ' + q(s.adapter) + ' ' + (jumbo ? 9000 : 1500) + ' >/dev/null 2>&1 || echo "This adapter does not take MTU ' + (jumbo ? 9000 : 1500) + '"');
  }
  tagged.forEach(function (n) {
    var name = (n.name && n.name !== '-') ? n.name : (n.label || 'VLAN ' + n.vlan);
    k++; L.push('echo "@@P ' + Math.round(15 + 70 * k / tagged.length) + ' VLAN ' + n.vlan + ' ' + clean(n.label || name) + ' - ' + (n.ip || 'no IP') + '"');
    L.push('echo "VLAN ' + n.vlan + '  ' + clean(name) + '  ->  ' + (n.ip || 'no IP') + '"');
    L.push('networksetup -createVLAN ' + q(name) + ' ' + q(s.adapter) + ' ' + (+n.vlan));
    L.push('d=$(vlan_dev ' + q(name) + '); svc=$(svc_for_dev "$d")');
    L.push('[ -z "$svc" ] && { networksetup -createnetworkservice ' + q(name) + ' "$d"; svc=' + q(name) + '; }');
    L.push('[ "$svc" != ' + q(name) + ' ] && networksetup -renamenetworkservice "$svc" ' + q(name) + ' && svc=' + q(name));
    L.push(n.ip ? 'networksetup -setmanual "$svc" ' + q(n.ip) + ' 255.255.255.0' : 'networksetup -setv4off "$svc"');
    var m = netMtu(s, n);
    if (m > 1500 || s.jumboSet) L.push('networksetup -setMTU "$d" ' + m + ' >/dev/null 2>&1 || ifconfig "$d" mtu ' + m + ' 2>/dev/null' + (m > 1500 ? '; echo "  ' + clean(n.label || name) + ' jumbo - MTU ' + m + '"' : ''));
  });
  var u = s.networks.filter(function (n) { return +n.vlan === 0; })[0];
  L.push('echo "@@P 90 Untagged network"', 'base=$(svc_for_dev ' + q(s.adapter) + ')');
  if (u) {
    if (u.name && u.name !== '-') L.push('[ -n "$base" ] && [ "$base" != ' + q(u.name) + ' ] && networksetup -renamenetworkservice "$base" ' + q(u.name) + ' && base=' + q(u.name));
    L.push('echo "Untagged  ' + clean(u.name || '') + '  ->  ' + (u.ip || 'no IP') + '"');
    L.push(u.ip ? '[ -n "$base" ] && networksetup -setmanual "$base" ' + q(u.ip) + ' 255.255.255.0' : '[ -n "$base" ] && networksetup -setv4off "$base"');
  } else L.push('[ -n "$base" ] && networksetup -setv4off "$base"');
  L.push('echo "@@P 96 Waiting for the network"', 'sleep 2', 'echo "@@P 100 Trunk is on"', 'echo "Trunk is on."');
  var r = startAdminJob(L.join('\n'), function (ok) { if (ok) { s.lastTags = tags; s.mode = 'Trunk'; s.jumboSet = jumbo; } saveSettings(s); return s; });
  if (!r.job) { saveSettings(s); r.settings = s; }
  return r;
}
function normal(s) {
  var tags = (s.lastTags || []).concat((s.networks || []).filter(function (n) { return +n.vlan > 0; }).map(function (n) { return +n.vlan; }));
  var port = s.adapterPortName || String(s.adapterPort || '').replace(/ \(en\d+\)$/, '');
  var r = startAdminJob(['echo "@@P 15 Removing the VLANs"', 'remove_tags ' + q(tags.join(' ')),
    'echo "@@P 65 Restoring the adapter name"', 'base=$(svc_for_dev ' + q(s.adapter) + ')',
    '[ -n "$base" ] && [ -n ' + q(port) + ' ] && [ "$base" != ' + q(port) + ' ] && networksetup -renamenetworkservice "$base" ' + q(port) + ' && base=' + q(port),
    s.jumboSet ? 'networksetup -setMTU ' + q(s.adapter) + ' 1500 >/dev/null 2>&1' : 'true',
    'echo "@@P 85 Switching to DHCP"',
    '[ -n "$base" ] && networksetup -setdhcp "$base" && echo "$base is a normal adapter again (DHCP)."',
    'echo "@@P 100 Back to a normal adapter"', 'true'].join('\n'), function (ok) { if (ok) { s.mode = 'Normal'; s.jumboSet = false; } saveSettings(s); return s; });
  if (!r.job) { saveSettings(s); r.settings = s; }
  return r;
}
function status(s) {
  if (!s.adapter) return 'Pick an adapter first.';
  var ifc = sh('ifconfig ' + s.adapter + ' 2>/dev/null');
  var lines = ['Adapter ' + s.adapter + ': ' + (/status: active/.test(ifc) ? 'connected' : 'NO LINK - check the cable and that it is in a trunk port')];
  var vl = sh('networksetup -listVLANs');
  (s.networks || []).forEach(function (n) {
    var dev = s.adapter;
    if (+n.vlan) { var m = new RegExp('User Defined Name: ' + String(n.name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\n[^\\n]*\\n[^\\n]*Port\\): (vlan\\d+)').exec(vl); dev = m ? m[1] : ''; }
    var ip = dev ? sh('ifconfig ' + dev + ' 2>/dev/null | awk \'/inet /{print $2; exit}\'') : '';
    lines.push('  ' + (+n.vlan ? 'VLAN ' + n.vlan : 'Untagged') + '   ' + n.name + '   ' + (dev || 'missing') + '   ' + (ip || '-'));
  });
  return lines.join('\n');
}

// ---------- messages from the window ----------
function fromPayload(d) {
  var s = loadSettings();
  if (d.adapter) { s.adapter = d.adapter; s.adapterPort = d.adapterPort; var a = adapters().filter(function (x) { return x.dev === d.adapter; })[0]; if (a) s.adapterPortName = a.portName; }
  if (d.show) { s.show = d.show; s.person = d.person; s.networks = d.networks; s.perf = d.perf || null; }
  return s;
}
function handle(msg) {
  var d = msg.data || {};
  switch (msg.action) {
    case 'state': return { shows: loadShows(), settings: loadSettings(), adapters: adapters(), showsDir: SHOWS_DIR, version: VERSION, platform: 'mac' };
    case 'adapters': return { adapters: adapters() };
    case 'trunk': return trunk(fromPayload(d));
    case 'normal': { var s = fromPayload(d); if (!s.adapter) return { ok: false, error: 'Pick the adapter first.' }; return normal(s); }
    case 'status': { var s2 = loadSettings(); return { text: status(s2.adapter ? s2 : fromPayload(d)) }; }
    case 'saveShow': { mkdirs(SHOWS_DIR); var f = safeFile(d.file); return writeText(SHOWS_DIR + '/' + f, JSON.stringify(d.obj, null, 2)) ? { ok: true, file: f } : { ok: false, error: 'Could not write ' + f }; }
    case 'deleteShow': {
      var p = SHOWS_DIR + '/' + safeFile(d.file);
      var ok = $.NSFileManager.defaultManager.trashItemAtURLResultingItemURLError($.NSURL.fileURLWithPath(p), null, null);
      return { ok: !!ok || !exists(p) };
    }
    case 'importShow': {
      var src; try { src = app.chooseFile({ withPrompt: 'Pick a show file (.json) to add:', ofType: ['public.json', 'json'] }).toString(); } catch (e) { return { text: 'Import cancelled.' }; }
      var o = readJson(src); if (!o || !o.networks) return { text: 'That file is not a Trunk Tool show.' };
      var name = safeFile(src.split('/').pop()); mkdirs(SHOWS_DIR); writeText(SHOWS_DIR + '/' + name, JSON.stringify(o, null, 2));
      return { shows: loadShows(), file: name, text: 'Imported ' + name };
    }
    case 'pickImage': {   // a logo for the Uplink faceplates; the page shrinks it before saving
      var ip; try { ip = app.chooseFile({ withPrompt: 'Pick a logo image (PNG with a transparent background works best):', ofType: ['public.image'] }).toString(); } catch (e) { return { cancelled: true }; }
      var nd = $.NSData.dataWithContentsOfFile(ip); if (!nd || nd.isNil()) return { error: 'Could not read that image.' };
      if (nd.length > 8000000) return { error: 'That image is over 8 MB - pick a smaller one.' };
      var ext = ip.split('.').pop().toLowerCase(), mime = ext === 'svg' ? 'image/svg+xml' : ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ext === 'tif' || ext === 'tiff' ? 'image/tiff' : 'image/' + ext;
      return { dataUrl: 'data:' + mime + ';base64,' + ObjC.unwrap(nd.base64EncodedStringWithOptions(0)), name: ip.split('/').pop() };
    }
    case 'jobStatus': return jobStatus(d.job);
    case 'setTheme': {   // title bar and window chrome follow the app's theme
      // Method calls only: assigning JS null to the property hands AppKit a non-appearance object and crashes the window
      appLog('setTheme ' + d.theme + ' (forced before: ' + THEME_FORCED + ')');
      if (!WIN) return {};
      if (d.theme === 'dark' || d.theme === 'light') {
        var ap = $.NSAppearance.appearanceNamed(d.theme === 'dark' ? 'NSAppearanceNameDarkAqua' : 'NSAppearanceNameAqua');
        appLog('  appearance object: ' + (ap && !ap.isNil() ? ObjC.unwrap(ap.name) : 'nil'));
        if (ap && !ap.isNil()) { WIN.setAppearance(ap); THEME_FORCED = true; }
        appLog('  set');
      } else if (THEME_FORCED) { WIN.setAppearance(null); THEME_FORCED = false; }   // back to following macOS
      return {};
    }
    case 'ping': return pingStart(d.ips);
    case 'pingRead': return pingRead(d.job);
    case 'link': return linkStart(d.op, d.servers);
    case 'linkRead': return linkRead(d.job);
    case 'linkOpen': { var k = String(d.key || '').replace(/[^A-Za-z0-9 ._-]/g, '-'); mkdirs(LINKS); sh('open ' + q(k && exists(LINKS + '/' + k) ? LINKS + '/' + k : LINKS)); return {}; }
    case 'linkSetPassword': {
      var acct = (d.user || '') + '@' + d.ip + '/' + (d.share || 'd3 Projects');
      sh('/usr/bin/security delete-generic-password -s ' + q(KC) + ' -a ' + q(acct) + ' >/dev/null 2>&1');
      if (!d.password) return { ok: true };
      sh('/usr/bin/security add-generic-password -U -s ' + q(KC) + ' -a ' + q(acct) + ' -w ' + q(d.password));
      return { ok: sh('/usr/bin/security find-generic-password -s ' + q(KC) + ' -a ' + q(acct) + ' >/dev/null 2>&1 && echo ok').trim() === 'ok' };
    }
    case 'danteInfo': return danteInfo(d.adapter);
    case 'danteSet': return danteSet(d);
    case 'savePrefs': { var sp = loadSettings(); sp.prefs = d.prefs; saveSettings(sp); return { ok: true }; }
    case 'openFolder': mkdirs(SHOWS_DIR); sh('open ' + q(SHOWS_DIR)); return {};
  }
  return { text: 'Unknown action ' + msg.action };
}

// =====================================================================================
//  WINDOW
// =====================================================================================
var UI_HTML = __UI_HTML__;
var webView = null, WIN = null, THEME_FORCED = false;
var BRIDGE_DEF = {
  name: 'TrunkToolBridge',
  methods: {
    'userContentController:didReceiveScriptMessage:': {
      types: ['void', ['id', 'id']],
      implementation: function (controller, message) {
        var msg = JSON.parse(ObjC.unwrap(message.body)), res;
        try { res = handle(msg); } catch (e) { res = { ok: false, text: 'Error: ' + e.message, error: e.message }; }
        // The completion handler must be a real function - a null one crashes osascript
        webView.evaluateJavaScriptCompletionHandler('TT.reply(' + msg.id + ',' + JSON.stringify(res) + ')', function (r, e) {});
      }
    },
    'windowWillClose:': { types: ['void', ['id']], implementation: function () { $.NSApp.terminate(null); } }
  }
};
function registerBridge() {   // protocols are optional - some macOS versions haven't loaded them yet
  try { var d = {}; for (var k in BRIDGE_DEF) d[k] = BRIDGE_DEF[k]; d.protocols = ['WKScriptMessageHandler', 'NSWindowDelegate']; ObjC.registerSubclass(d); }
  catch (e) { ObjC.registerSubclass(BRIDGE_DEF); }
}
function menuItem(menu, title, key, sel) { menu.addItem($.NSMenuItem.alloc.initWithTitleActionKeyEquivalent(title, sel, key)); }
function buildMenus() {
  var bar = $.NSMenu.alloc.init;
  var a = $.NSMenuItem.alloc.init; bar.addItem(a);
  var am = $.NSMenu.alloc.init; menuItem(am, 'Hide Trunk Tool', 'h', 'hide:'); menuItem(am, 'Quit Trunk Tool', 'q', 'terminate:'); a.setSubmenu(am);
  var e = $.NSMenuItem.alloc.init; bar.addItem(e);
  var em = $.NSMenu.alloc.initWithTitle('Edit');
  menuItem(em, 'Undo', 'z', 'undo:'); menuItem(em, 'Cut', 'x', 'cut:'); menuItem(em, 'Copy', 'c', 'copy:'); menuItem(em, 'Paste', 'v', 'paste:'); menuItem(em, 'Select All', 'a', 'selectAll:');
  e.setSubmenu(em);
  $.NSApp.setMainMenu(bar);
}
function showWindow(standalone) {
  var nsapp = $.NSApplication.sharedApplication;
  nsapp.setActivationPolicy(0);
  buildMenus();
  var wk = $.WKWebView;   // load WebKit
  registerBridge();
  var bridge = $.TrunkToolBridge.alloc.init;
  var config = $.WKWebViewConfiguration.alloc.init;
  config.userContentController.addScriptMessageHandlerName(bridge, 'tt');
  var rect = $.NSMakeRect(0, 0, 1000, 720);
  var win = $.NSWindow.alloc.initWithContentRectStyleMaskBackingDefer(rect, 1 | 2 | 4 | 8, 2, false);   // titled, closable, miniaturizable, resizable
  WIN = win;
  win.title = 'Trunk Tool';
  win.minSize = $.NSMakeSize(860, 600);
  win.delegate = bridge;
  win.releasedWhenClosed = false;
  webView = $.WKWebView.alloc.initWithFrameConfiguration(rect, config);
  webView.autoresizingMask = 2 | 16;
  win.contentView = webView;
  // Loaded from a file (not a string) so a reload brings the app back instead of a blank page
  mkdirs(DATA_DIR); var uiFile = DATA_DIR + '/ui.html';
  if (writeText(uiFile, UI_HTML)) webView.loadFileURLAllowingReadAccessToURL($.NSURL.fileURLWithPath(uiFile), $.NSURL.fileURLWithPath(DATA_DIR));
  else webView.loadHTMLStringBaseURL(UI_HTML, $.NSURL.URLWithString('about:blank'));
  win.center;
  win.makeKeyAndOrderFront(null);
  nsapp.activateIgnoringOtherApps(true);
  if (SMOKE) startSmokeTest();
  if (standalone) nsapp.run;   // osascript needs its own run loop; the .app already has one
}

// Release test: the build machine asks the app to report what the window shows, then quit
var SMOKE = null;
function startSmokeTest() {
  var started = Date.now();
  $.NSTimer.scheduledTimerWithTimeIntervalRepeatsBlock(0.5, true, function (timer) {
    if (Date.now() - started > 90000) { writeText(SMOKE, 'FAIL timeout'); timer.invalidate; $.NSApp.terminate(null); return; }
    webView.evaluateJavaScriptCompletionHandler("window.TT && TT.smoke ? TT.smoke() : ''", function (result, error) {
      var r = null; try { r = JSON.parse(ObjC.unwrap(result)); } catch (e) { }
      if (r && r.shows > 0 && r.ping !== 'wait') { writeText(SMOKE, (r.ping === 'ok' && r.rack && /^ok/.test(r.uplink || '') ? 'OK ' : 'FAIL ') + JSON.stringify(r)); $.NSApp.terminate(null); }
    });
  });
}

function run(argv) {
  var proc = $.NSProcessInfo.processInfo.processName.js;
  var fromCommand = proc === 'osascript';
  if (fromCommand) BUNDLED_SHOWS = parentDir(argv && argv[0] ? argv[0] : '.') + '/shows';
  else BUNDLED_SHOWS = app.pathTo(this).toString() + '/Contents/Resources/shows';
  if (exists(DATA_DIR + '/smoke.request')) { SMOKE = readText(DATA_DIR + '/smoke.request').trim(); $.NSFileManager.defaultManager.removeItemAtPathError(DATA_DIR + '/smoke.request', null); }
  try { seedShows(); showWindow(fromCommand); }
  catch (e) { if (SMOKE) { writeText(SMOKE, 'FAIL ' + e); $.NSApp.terminate(null); return; } app.displayAlert('Trunk Tool could not open its window', { message: String(e) + '\n\nPlease send this message to Dwain.' }); }
}
