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

var VERSION = '1.0.0';
var HOME = $.NSHomeDirectory().js;
var DATA_DIR = HOME + '/Library/Application Support/TrunkTool';
var SETTINGS = DATA_DIR + '/settings.json';
var SHOWS_DIR = HOME + '/Documents/Trunk Tool/Shows';
var BUNDLED_SHOWS = '';   // shows that ship with the tool (copied into SHOWS_DIR the first time)

// ---------- files and shell ----------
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
function runAdmin(script) {
  var f = '/tmp/trunktool_' + Date.now() + '.sh';
  writeText(f, '#!/bin/bash\n' + SH_HELPERS + '\n' + script + '\n');
  try { return { ok: true, text: app.doShellScript('/bin/bash ' + q(f) + ' 2>&1; rm -f ' + q(f), { administratorPrivileges: true, withPrompt: 'Trunk Tool wants to change your network settings.' }).replace(/\r/g, '\n') }; }
  catch (e) { sh('rm -f ' + q(f)); return { ok: false, text: 'Cancelled or failed: ' + e.message, error: /cancel/i.test(e.message) ? 'Cancelled' : 'Failed - see Activity' }; }
}

// ---------- settings ----------
function loadSettings() { return readJson(SETTINGS) || {}; }
function saveSettings(s) { mkdirs(DATA_DIR); writeText(SETTINGS, JSON.stringify(s, null, 2)); }

// ---------- trunk / normal / status ----------
function clean(t) { return String(t).replace(/["$`\\]/g, ''); }
function trunk(s) {
  var tagged = s.networks.filter(function (n) { return +n.vlan > 0; });
  var tags = tagged.map(function (n) { return +n.vlan; });
  var L = ['remove_tags ' + q((s.lastTags || []).concat(tags).join(' '))];
  tagged.forEach(function (n) {
    var name = (n.name && n.name !== '-') ? n.name : (n.label || 'VLAN ' + n.vlan);
    L.push('echo "VLAN ' + n.vlan + '  ' + clean(name) + '  ->  ' + (n.ip || 'no IP') + '"');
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
    L.push('echo "Untagged  ' + clean(u.name || '') + '  ->  ' + (u.ip || 'no IP') + '"');
    L.push(u.ip ? '[ -n "$base" ] && networksetup -setmanual "$base" ' + q(u.ip) + ' 255.255.255.0' : '[ -n "$base" ] && networksetup -setv4off "$base"');
  } else L.push('[ -n "$base" ] && networksetup -setv4off "$base"');
  L.push('sleep 2; echo "Trunk is on."');
  var r = runAdmin(L.join('\n'));
  if (r.ok) { s.lastTags = tags; s.mode = 'Trunk'; }
  saveSettings(s); r.settings = s; return r;
}
function normal(s) {
  var tags = (s.lastTags || []).concat((s.networks || []).filter(function (n) { return +n.vlan > 0; }).map(function (n) { return +n.vlan; }));
  var port = s.adapterPortName || String(s.adapterPort || '').replace(/ \(en\d+\)$/, '');
  var r = runAdmin(['remove_tags ' + q(tags.join(' ')),
    'base=$(svc_for_dev ' + q(s.adapter) + ')',
    '[ -n "$base" ] && [ -n ' + q(port) + ' ] && [ "$base" != ' + q(port) + ' ] && networksetup -renamenetworkservice "$base" ' + q(port) + ' && base=' + q(port),
    '[ -n "$base" ] && networksetup -setdhcp "$base" && echo "$base is a normal adapter again (DHCP)."'].join('\n'));
  if (r.ok) s.mode = 'Normal';
  saveSettings(s); r.settings = s; return r;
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
  if (d.show) { s.show = d.show; s.person = d.person; s.networks = d.networks; }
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
    case 'openFolder': mkdirs(SHOWS_DIR); sh('open ' + q(SHOWS_DIR)); return {};
  }
  return { text: 'Unknown action ' + msg.action };
}

// =====================================================================================
//  WINDOW
// =====================================================================================
var UI_HTML = "<!DOCTYPE html>\n<html><head><meta charset=\"utf-8\"><meta name=\"color-scheme\" content=\"light dark\">\n<title>Trunk Tool</title>\n<style>\n:root{\n --bg:#f5f5f7;--side:#e8e8ed;--card:#ffffff;--line:#e5e5ea;--text:#1d1d1f;--dim:#6e6e73;--faint:#aeaeb2;\n --accent:#0a84ff;--green:#30d158;--red:#ff3b30;--field:#f2f2f7;--sel:#0a84ff;--shadow:0 1px 2px rgba(0,0,0,.06),0 0 0 .5px rgba(0,0,0,.06);\n}\n@media (prefers-color-scheme: dark){:root{\n --bg:#1e1e1e;--side:#262626;--card:#2c2c2e;--line:#3a3a3c;--text:#f5f5f7;--dim:#98989d;--faint:#636366;\n --field:#3a3a3c;--shadow:0 0 0 .5px rgba(255,255,255,.06);}}\n*{box-sizing:border-box}\nhtml,body{height:100%}\nbody{margin:0;background:var(--bg);color:var(--text);font:14px/1.4 -apple-system,BlinkMacSystemFont,\"SF Pro Text\",\"Segoe UI Variable Text\",\"Segoe UI\",system-ui,sans-serif;-webkit-font-smoothing:antialiased;display:flex;overflow:hidden;user-select:none;-webkit-user-select:none}\nbutton{font:inherit;color:inherit;cursor:pointer}\ninput,select{font:inherit;color:inherit}\n/* ---------- sidebar ---------- */\naside{width:230px;background:var(--side);display:flex;flex-direction:column;border-right:.5px solid var(--line)}\naside h3{margin:18px 18px 6px;font-size:11px;font-weight:600;color:var(--dim);letter-spacing:.3px}\n#shows{flex:1;overflow:auto;padding:0 10px}\n.show{display:flex;align-items:center;gap:9px;padding:7px 10px;border-radius:7px;cursor:default;margin-bottom:1px}\n.show .ico{width:22px;height:22px;border-radius:6px;background:linear-gradient(135deg,#5e5ce6,#0a84ff);display:grid;place-items:center;color:#fff;font-size:11px;font-weight:700;flex:none}\n.show .nm{flex:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}\n.show .dot{width:6px;height:6px;border-radius:50%;background:var(--faint);display:none}\n.show.dirty .dot{display:block}\n.show.on .ico{background:linear-gradient(135deg,#30d158,#0fb36d)}\n.show.sel{background:var(--sel);color:#fff}\n.show.sel .dot{background:#fff}\n.sidebar-bar{display:flex;align-items:center;gap:2px;padding:8px 10px;border-top:.5px solid var(--line)}\n.sq{width:28px;height:24px;border:none;border-radius:6px;background:transparent;font-size:17px;line-height:1;color:var(--dim)}\n.sq:hover{background:rgba(127,127,127,.15);color:var(--text)}\n.sidebar-bar .sp{flex:1}\n.link{border:none;background:none;color:var(--accent);font-size:12.5px;padding:4px 6px;border-radius:6px}\n.link:hover{background:rgba(10,132,255,.1)}\n/* ---------- main ---------- */\nmain{flex:1;overflow:auto;padding:26px 34px 30px}\n.wrap{max-width:760px;margin:0 auto}\n.title{display:flex;align-items:baseline;gap:12px}\n#showName{font-size:26px;font-weight:700;letter-spacing:-.3px;border:none;background:transparent;padding:2px 6px;margin-left:-6px;border-radius:7px;width:100%;outline:none;-webkit-user-select:text;user-select:text}\n#showName:hover{background:rgba(127,127,127,.08)}\n#showName:focus{background:var(--card);box-shadow:0 0 0 3px rgba(10,132,255,.35)}\n#notes{color:var(--dim);font-size:12.5px;margin:2px 0 18px;min-height:4px}\n.group-title{font-size:12px;font-weight:600;color:var(--dim);margin:22px 4px 7px;letter-spacing:.2px}\n.card{background:var(--card);border-radius:12px;box-shadow:var(--shadow);overflow:hidden}\n.row{display:flex;align-items:center;gap:12px;padding:11px 16px;min-height:46px}\n.row+.row{border-top:.5px solid var(--line)}\n.row .lbl{flex:1}\n.row .sub{color:var(--dim);font-size:12.5px}\n/* trunk hero */\n.hero{display:flex;align-items:center;gap:14px;padding:16px 18px}\n.hero .big{width:42px;height:42px;border-radius:11px;display:grid;place-items:center;background:var(--field);color:var(--dim);flex:none;transition:.2s}\n.hero.on .big{background:linear-gradient(135deg,#30d158,#0fb36d);color:#fff}\n.hero .txt{flex:1}\n.hero .t1{font-size:16px;font-weight:600}\n.hero .t2{color:var(--dim);font-size:13px}\n/* switch */\n.switch{position:relative;width:51px;height:31px;flex:none}\n.switch input{display:none}\n.switch span{position:absolute;inset:0;border-radius:31px;background:rgba(120,120,128,.32);transition:.2s}\n.switch span:before{content:\"\";position:absolute;width:27px;height:27px;left:2px;top:2px;border-radius:50%;background:#fff;box-shadow:0 2px 4px rgba(0,0,0,.2);transition:.2s}\n.switch input:checked+span{background:var(--green)}\n.switch input:checked+span:before{transform:translateX(20px)}\n.switch.busy span{opacity:.5}\n/* popups */\nselect{appearance:none;-webkit-appearance:none;border:none;background:var(--field) url(\"data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='10' height='12'><path d='M2 4.5l3-3 3 3M2 7.5l3 3 3-3' fill='none' stroke='%238e8e93' stroke-width='1.4' stroke-linecap='round'/></svg>\") no-repeat right 9px center;padding:6px 28px 6px 11px;border-radius:7px;max-width:380px;min-width:200px;text-overflow:ellipsis;outline:none}\nselect:focus{box-shadow:0 0 0 3px rgba(10,132,255,.35)}\n.status-dot{width:8px;height:8px;border-radius:50%;background:var(--faint);flex:none}\n.status-dot.up{background:var(--green)}\n/* networks */\n.nethead,.net{display:grid;grid-template-columns:96px 1.1fr 1.4fr 1.1fr 26px;gap:10px;align-items:center;padding:0 16px}\n.nethead{font-size:11.5px;color:var(--dim);font-weight:500;padding-top:10px;padding-bottom:6px}\n.net{min-height:44px;border-top:.5px solid var(--line)}\n.net input{border:none;background:transparent;padding:6px 8px;margin-left:-8px;border-radius:6px;outline:none;width:100%;-webkit-user-select:text;user-select:text}\n.net input:hover{background:var(--field)}\n.net input:focus{background:var(--field);box-shadow:0 0 0 3px rgba(10,132,255,.35)}\n.net input.ip{font-variant-numeric:tabular-nums;font-family:ui-monospace,\"SF Mono\",Menlo,Consolas,monospace;font-size:13px}\n.net input.bad{box-shadow:0 0 0 2px var(--red)!important;background:rgba(255,59,48,.08)}\n.vlan{display:flex;align-items:center;gap:4px;background:var(--field);border-radius:20px;padding:0 4px 0 10px;width:88px}\n.vlan b{font-size:11px;color:var(--dim);font-weight:600}\n.vlan input{width:46px;margin:0;padding:4px 4px;text-align:left;font-weight:600}\n.vlan input:hover,.vlan input:focus{background:transparent;box-shadow:none}\n.vlan.untag b{color:var(--accent)}\n.del{width:22px;height:22px;border-radius:50%;border:none;background:transparent;color:var(--faint);font-size:16px;line-height:1;opacity:0}\n.net:hover .del{opacity:1}\n.del:hover{background:var(--red);color:#fff}\n.addrow{display:flex;align-items:center;gap:8px;padding:11px 16px;border-top:.5px solid var(--line);color:var(--accent);cursor:pointer}\n.addrow:hover{background:rgba(10,132,255,.06)}\n.hint{color:var(--dim);font-size:12px;margin:8px 4px 0}\n/* buttons */\n.bar{display:flex;align-items:center;gap:10px;margin-top:22px}\n.bar .sp{flex:1}\n.btn{border:none;border-radius:7px;padding:6px 14px;background:var(--card);box-shadow:var(--shadow)}\n.btn:hover{filter:brightness(.97)}\n.btn.primary{background:var(--accent);color:#fff;box-shadow:none}\n.btn:disabled{opacity:.45;cursor:default;filter:none}\n.btn.apply{background:var(--green);color:#fff;box-shadow:none;font-weight:600}\n/* activity */\ndetails{margin-top:18px}\nsummary{color:var(--dim);font-size:12.5px;cursor:pointer;list-style:none;padding:4px}\nsummary::-webkit-details-marker{display:none}\nsummary:before{content:\"\\25B8  \"}\ndetails[open] summary:before{content:\"\\25BE  \"}\n#log{margin-top:6px;background:var(--card);box-shadow:var(--shadow);border-radius:10px;padding:10px 14px;font:12px/1.5 ui-monospace,\"SF Mono\",Menlo,Consolas,monospace;color:var(--dim);white-space:pre-wrap;max-height:180px;overflow:auto;-webkit-user-select:text;user-select:text}\n/* toast + sheet */\n#toast{position:fixed;left:50%;bottom:24px;transform:translateX(-50%) translateY(20px);background:rgba(40,40,42,.92);color:#fff;padding:9px 16px;border-radius:10px;font-size:13px;opacity:0;transition:.25s;pointer-events:none;max-width:70%}\n#toast.show{opacity:1;transform:translateX(-50%)}\n#toast.err{background:rgba(200,30,30,.95)}\n.veil{position:fixed;inset:0;background:rgba(0,0,0,.25);display:none;align-items:flex-start;justify-content:center;padding-top:90px}\n.veil.show{display:flex}\n.sheet{background:var(--card);border-radius:14px;width:380px;padding:20px;box-shadow:0 20px 50px rgba(0,0,0,.3)}\n.sheet h4{margin:0 0 4px;font-size:15px}\n.sheet p{margin:0 0 14px;color:var(--dim);font-size:13px}\n.sheet label{display:block;font-size:12px;color:var(--dim);margin:10px 0 4px}\n.sheet input{width:100%;border:none;background:var(--field);border-radius:7px;padding:8px 10px;outline:none;-webkit-user-select:text;user-select:text}\n.sheet input:focus{box-shadow:0 0 0 3px rgba(10,132,255,.35)}\n.sheet .bar{margin-top:18px}\n.empty{color:var(--dim);text-align:center;padding:60px 0}\n</style></head>\n<body>\n<aside>\n <h3>SHOWS</h3>\n <div id=\"shows\"></div>\n <div class=\"sidebar-bar\">\n  <button class=\"sq\" id=\"newShow\" title=\"New show\">+</button>\n  <button class=\"sq\" id=\"delShow\" title=\"Delete show\">&minus;</button>\n  <span class=\"sp\"></span>\n  <button class=\"link\" id=\"importShow\" title=\"Add a show file someone sent you\">Import</button>\n  <button class=\"link\" id=\"openFolder\" title=\"Open the folder with the show files\">Folder</button>\n </div>\n</aside>\n<main><div class=\"wrap\" id=\"page\">\n <div class=\"title\"><input id=\"showName\" spellcheck=\"false\" title=\"Click to rename the show\"></div>\n <div id=\"notes\"></div>\n\n <div class=\"card hero\" id=\"hero\">\n  <div class=\"big\"><svg width=\"22\" height=\"22\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><rect x=\"2\" y=\"3\" width=\"20\" height=\"7\" rx=\"2\"/><rect x=\"2\" y=\"14\" width=\"20\" height=\"7\" rx=\"2\"/><path d=\"M6 6.5h.01M6 17.5h.01\"/></svg></div>\n  <div class=\"txt\"><div class=\"t1\" id=\"heroTitle\">VLAN Trunk</div><div class=\"t2\" id=\"heroSub\">Off</div></div>\n  <button class=\"btn apply\" id=\"applyBtn\" style=\"display:none\">Apply Changes</button>\n  <label class=\"switch\" id=\"sw\"><input type=\"checkbox\" id=\"trunkSwitch\"><span></span></label>\n </div>\n\n <div class=\"group-title\">This computer</div>\n <div class=\"card\">\n  <div class=\"row\"><span class=\"lbl\">Person</span><select id=\"person\"></select></div>\n  <div class=\"row\"><span class=\"status-dot\" id=\"adDot\"></span><span class=\"lbl\">Adapter</span><select id=\"adapter\"></select><button class=\"sq\" id=\"refresh\" title=\"Look for adapters again\">&#x21bb;</button></div>\n </div>\n\n <div class=\"group-title\">Networks</div>\n <div class=\"card\">\n  <div class=\"nethead\"><span>VLAN</span><span>Network</span><span>Adapter name</span><span>IP address</span><span></span></div>\n  <div id=\"nets\"></div>\n  <div class=\"addrow\" id=\"addNet\"><span style=\"font-size:18px;line-height:1\">+</span> Add Network</div>\n </div>\n <div class=\"hint\">VLAN 0 = untagged. Mask 255.255.255.0 &middot; no router, so internet stays on Wi-Fi. Leave an IP empty for no IP.</div>\n\n <div class=\"bar\">\n  <button class=\"btn\" id=\"statusBtn\">Check Status</button>\n  <span class=\"sp\"></span>\n  <button class=\"btn\" id=\"revertBtn\">Revert</button>\n  <button class=\"btn primary\" id=\"saveBtn\">Save Show</button>\n </div>\n <details id=\"act\"><summary>Activity</summary><div id=\"log\"></div></details>\n</div></main>\n\n<div class=\"veil\" id=\"veil\"><div class=\"sheet\">\n <h4 id=\"shTitle\"></h4><p id=\"shText\"></p><div id=\"shFields\"></div>\n <div class=\"bar\"><span class=\"sp\"></span><button class=\"btn\" id=\"shCancel\">Cancel</button><button class=\"btn primary\" id=\"shOk\">OK</button></div>\n</div></div>\n<div id=\"toast\"></div>\n\n<script>\n// ===================== bridge (Mac: WKWebView, Windows: WebView2) =====================\nvar pending = {}, seq = 0;\nfunction call(action, data) {\n  return new Promise(function (ok) {\n    var id = ++seq; pending[id] = ok;\n    var m = JSON.stringify({ id: id, action: action, data: data || {} });\n    if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.tt) window.webkit.messageHandlers.tt.postMessage(m);\n    else if (window.chrome && window.chrome.webview) window.chrome.webview.postMessage(m);\n    else ok({ text: 'No app bridge' });\n  });\n}\nwindow.TT = { reply: function (id, res) { var f = pending[id]; delete pending[id]; if (f) f(res || {}); } };\nif (window.chrome && window.chrome.webview) window.chrome.webview.addEventListener('message', function (e) { var d = typeof e.data === 'string' ? JSON.parse(e.data) : e.data; TT.reply(d.id, d.res); });\n\n// ===================== pure logic (also unit-tested) =====================\nvar Logic = {\n  validIp: function (ip) { var m = /^(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})$/.exec(ip); return !!m && [1, 2, 3, 4].every(function (i) { return +m[i] <= 255; }); },\n  first3: function (s) { return String(s || '').split('/')[0].split('.').slice(0, 3).join('.'); },\n  personIp: function (n, p) {\n    if (p && p.ips && p.ips[n.label]) return p.ips[n.label];\n    if (!p || !n.subnet || !p.host) return '';\n    return Logic.first3(n.subnet) + '.' + p.host;\n  },\n  rowsFor: function (show, personName) {\n    var p = (show.people || []).filter(function (x) { return x.name === personName; })[0];\n    return (show.networks || []).map(function (n) { return { label: n.label, vlan: +n.vlan, name: n.name, ip: Logic.personIp(n, p) }; });\n  },\n  check: function (rows) {\n    var vl = {}, nm = {}, ips = {};\n    if (!rows.length) return 'Add at least one network.';\n    for (var i = 0; i < rows.length; i++) {\n      var n = rows[i], lab = n.label || ('Row ' + (i + 1));\n      if (!/^\\d+$/.test(String(n.vlan)) || +n.vlan > 4094) return lab + ': VLAN must be a number from 0 to 4094.';\n      if (vl[+n.vlan]) return 'VLAN ' + n.vlan + ' is used twice.'; vl[+n.vlan] = 1;\n      if (!String(n.name || '').trim()) return lab + ': give it an adapter name.';\n      if (nm[n.name]) return 'The name \"' + n.name + '\" is used twice.'; nm[n.name] = 1;\n      if (n.ip) { if (!Logic.validIp(n.ip)) return lab + ': ' + n.ip + ' is not a valid IP address.'; if (ips[n.ip]) return 'The IP ' + n.ip + ' is used twice.'; ips[n.ip] = 1; }\n    }\n    return null;\n  },\n  // Put the table back into the show: subnets from the IPs, and the person's number (+ exceptions)\n  merge: function (show, rows, personName) {\n    var o = JSON.parse(JSON.stringify(show)); var old = {};\n    (o.networks || []).forEach(function (n) { old[n.label] = n; });\n    o.networks = rows.map(function (r) {\n      var prev = old[r.label] || {};\n      return { label: r.label, vlan: +r.vlan, subnet: r.ip ? Logic.first3(r.ip) + '.0/24' : (prev.subnet || ''), name: r.name };\n    });\n    if (personName) {\n      var counts = {}, best = null;\n      rows.forEach(function (r) { if (r.ip) { var h = r.ip.split('.')[3]; counts[h] = (counts[h] || 0) + 1; if (!best || counts[h] > counts[best]) best = h; } });\n      if (best) {\n        var p = { name: personName, host: +best }, ips = {};\n        rows.forEach(function (r) { if (r.ip && r.ip.split('.')[3] !== best) ips[r.label] = r.ip; });\n        if (Object.keys(ips).length) p.ips = ips;\n        var list = o.people || [], at = -1;\n        list.forEach(function (x, i) { if (x.name === personName) at = i; });\n        if (at >= 0) list[at] = p; else list.push(p);\n        o.people = list;\n      }\n    }\n    return o;\n  },\n  fileName: function (name) { return (String(name || 'show').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'show') + '.json'; },\n  blank: function (name) { return { show: name, networks: [{ label: 'CONTROL', vlan: 0, name: 'CONTROL', subnet: '192.168.1.0/24' }, { label: 'd3Net', vlan: 10, name: 'A - d3Net 10Gbit', subnet: '10.0.10.0/24' }], people: [], notes: [] }; }\n};\nif (typeof module !== 'undefined') module.exports = Logic;\n\n// ===================== state =====================\nvar S = { shows: [], i: 0, rows: [], settings: {}, adapters: [], person: '', applied: null, busy: false };\nfunction $(id) { return document.getElementById(id); }\nfunction cur() { return S.shows[S.i]; }\nfunction log(t) { var l = $('log'); l.textContent += (l.textContent ? '\\n' : '') + t; l.scrollTop = l.scrollHeight; }\nvar toastT; function toast(t, err) { var e = $('toast'); e.textContent = t; e.className = 'show' + (err ? ' err' : ''); clearTimeout(toastT); toastT = setTimeout(function () { e.className = err ? 'err' : ''; }, err ? 4200 : 2400); }\nfunction esc(s) { return String(s).replace(/[&<>\"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '\"': '&quot;' }[c]; }); }\n\nfunction sheet(title, text, fields) {\n  return new Promise(function (done) {\n    $('shTitle').textContent = title; $('shText').textContent = text || '';\n    $('shFields').innerHTML = (fields || []).map(function (f, i) { return '<label>' + esc(f.label) + '</label><input id=\"shf' + i + '\" value=\"' + esc(f.value || '') + '\" placeholder=\"' + esc(f.placeholder || '') + '\">'; }).join('');\n    $('veil').className = 'veil show';\n    var first = $('shf0'); if (first) setTimeout(function () { first.focus(); first.select(); }, 30);\n    function close(ok) { $('veil').className = 'veil'; $('shOk').onclick = $('shCancel').onclick = null; document.onkeydown = null;\n      done(ok ? (fields || []).map(function (f, i) { return $('shf' + i).value.trim(); }) : null); }\n    $('shOk').onclick = function () { close(true); }; $('shCancel').onclick = function () { close(false); };\n    document.onkeydown = function (e) { if (e.key === 'Enter') close(true); if (e.key === 'Escape') close(false); };\n  });\n}\n\n// ===================== render =====================\nfunction isOn() { return S.settings.mode === 'Trunk'; }\nfunction renderShows() {\n  $('shows').innerHTML = '';\n  S.shows.forEach(function (sh, i) {\n    var d = document.createElement('div');\n    d.className = 'show' + (i === S.i ? ' sel' : '') + (sh.dirty ? ' dirty' : '') + (isOn() && S.settings.show === sh.obj.show ? ' on' : '');\n    d.innerHTML = '<div class=\"ico\">' + esc((sh.obj.show || '?').charAt(0).toUpperCase()) + '</div><div class=\"nm\">' + esc(sh.obj.show || 'Untitled') + '</div><div class=\"dot\"></div>';\n    d.onclick = function () { selectShow(i); };\n    $('shows').appendChild(d);\n  });\n}\nfunction renderHero() {\n  var on = isOn(), a = S.adapters.filter(function (x) { return x.dev === S.settings.adapter; })[0];\n  $('trunkSwitch').checked = on;\n  $('hero').className = 'card hero' + (on ? ' on' : '');\n  $('heroTitle').textContent = on ? 'VLAN Trunk is On' : 'VLAN Trunk is Off';\n  $('heroSub').textContent = on ? ((S.settings.show || '') + ' \\u00b7 ' + (S.settings.person || '') + ' \\u00b7 ' + (a ? a.port : (S.settings.adapterPort || S.settings.adapter || ''))) : 'The adapter works as a normal network adapter (internet).';\n  var changed = on && S.applied && S.settings.show === cur().obj.show && JSON.stringify(S.rows) !== S.applied;\n  $('applyBtn').style.display = changed ? '' : 'none';\n}\nfunction renderPeople() {\n  var people = (cur().obj.people || []).map(function (p) { return p.name; });\n  var sel = $('person'); sel.innerHTML = '';\n  people.forEach(function (n) { var o = document.createElement('option'); o.value = n; o.textContent = n; sel.appendChild(o); });\n  var c = document.createElement('option'); c.value = ''; c.textContent = people.length ? 'Someone else (type IPs)' : 'Type the IPs below'; sel.appendChild(c);\n  var a = document.createElement('option'); a.value = '+new'; a.textContent = 'Add Person\\u2026'; sel.appendChild(a);\n  sel.value = people.indexOf(S.person) >= 0 ? S.person : '';\n}\nfunction renderAdapters() {\n  var sel = $('adapter'); sel.innerHTML = '';\n  if (!S.adapters.length) { var o = document.createElement('option'); o.textContent = 'No wired adapter found'; o.value = ''; sel.appendChild(o); }\n  S.adapters.forEach(function (a) { var o = document.createElement('option'); o.value = a.dev; o.textContent = a.port + (a.up ? '  \\u00b7  ' + (a.speed || 'connected') : '  \\u00b7  not connected'); sel.appendChild(o); });\n  var want = S.settings.adapter; if (!S.adapters.some(function (a) { return a.dev === want; })) want = S.adapters.length ? S.adapters[0].dev : '';\n  sel.value = want; updateDot();\n}\nfunction updateDot() { var a = S.adapters.filter(function (x) { return x.dev === $('adapter').value; })[0]; $('adDot').className = 'status-dot' + (a && a.up ? ' up' : ''); }\nfunction renderNets() {\n  var box = $('nets'); box.innerHTML = '';\n  S.rows.forEach(function (r, i) {\n    var d = document.createElement('div'); d.className = 'net';\n    d.innerHTML = '<div class=\"vlan' + (+r.vlan === 0 ? ' untag' : '') + '\"><b>' + (+r.vlan === 0 ? 'UNTAG' : 'VLAN') + '</b><input data-k=\"vlan\" value=\"' + esc(r.vlan) + '\"></div>' +\n      '<input data-k=\"label\" value=\"' + esc(r.label) + '\" placeholder=\"Network\">' +\n      '<input data-k=\"name\" value=\"' + esc(r.name) + '\" placeholder=\"Adapter name\">' +\n      '<input data-k=\"ip\" class=\"ip\" value=\"' + esc(r.ip) + '\" placeholder=\"no IP\">' +\n      '<button class=\"del\" title=\"Remove\">&minus;</button>';\n    Array.prototype.forEach.call(d.querySelectorAll('input'), function (inp) {\n      inp.spellcheck = false;\n      validate(inp);\n      inp.oninput = function () { var k = inp.getAttribute('data-k'); r[k] = k === 'vlan' ? inp.value.trim() : inp.value; validate(inp);\n        if (k === 'vlan') { var v = d.querySelector('.vlan'); v.className = 'vlan' + (inp.value.trim() === '0' ? ' untag' : ''); v.querySelector('b').textContent = inp.value.trim() === '0' ? 'UNTAG' : 'VLAN'; }\n        markDirty(); };\n    });\n    d.querySelector('.del').onclick = function () { S.rows.splice(i, 1); renderNets(); markDirty(); };\n    box.appendChild(d);\n  });\n}\nfunction validate(inp) {\n  var k = inp.getAttribute('data-k'), v = inp.value.trim(), bad = false;\n  if (k === 'ip') bad = v !== '' && !Logic.validIp(v);\n  if (k === 'vlan') bad = !/^\\d+$/.test(v) || +v > 4094;\n  if (k === 'name') bad = v === '';\n  inp.className = (k === 'ip' ? 'ip' : '') + (bad ? ' bad' : '');\n}\nfunction render() { renderShows(); $('showName').value = cur().obj.show; $('notes').textContent = [cur().obj['switch']].concat(cur().obj.notes || []).filter(Boolean).join('  \\u00b7  '); renderPeople(); renderNets(); renderHero(); $('saveBtn').disabled = !cur().dirty; $('revertBtn').disabled = !cur().dirty || !cur().file; }\n\nfunction cleanRows() { return S.rows.map(function (r) { return { label: String(r.label || '').trim(), vlan: String(r.vlan).trim() === '' ? '' : +r.vlan, name: String(r.name || '').trim(), ip: String(r.ip || '').trim() }; }); }\nfunction markDirty() { var sh = cur(); var merged = Logic.merge(sh.obj, cleanRows(), S.person); sh.dirty = !sh.file || JSON.stringify(merged) !== JSON.stringify(sh.obj) || sh.renamed; renderShows(); renderHero(); $('saveBtn').disabled = !sh.dirty; $('revertBtn').disabled = !sh.dirty || !sh.file; }\n\nfunction selectShow(i, keepPerson) {\n  S.i = i; var sh = cur();\n  var people = (sh.obj.people || []).map(function (p) { return p.name; });\n  if (!keepPerson) S.person = (S.settings.show === sh.obj.show && people.indexOf(S.settings.person) >= 0) ? S.settings.person : (people[0] || '');\n  if (S.settings.show === sh.obj.show && S.settings.networks && S.settings.person === S.person) S.rows = JSON.parse(JSON.stringify(S.settings.networks));\n  else S.rows = Logic.rowsFor(sh.obj, S.person);\n  render(); markDirty();\n}\n\n// ===================== actions =====================\nfunction busy(on) { S.busy = on; ['saveBtn', 'statusBtn', 'applyBtn', 'newShow', 'delShow', 'refresh'].forEach(function (id) { $(id).disabled = on; }); $('sw').className = 'switch' + (on ? ' busy' : ''); document.body.style.cursor = on ? 'progress' : ''; }\nfunction act(action, data, msg) {\n  busy(true); if (msg) log(msg);\n  return new Promise(function (done) {\n    setTimeout(function () { call(action, data).then(function (r) { busy(false); if (r.text) log(r.text); if (r.settings) S.settings = r.settings; done(r); }); }, 60);\n  });\n}\nfunction payload() {\n  var a = S.adapters.filter(function (x) { return x.dev === $('adapter').value; })[0];\n  return { show: cur().obj.show, person: S.person, networks: cleanRows(), adapter: a ? a.dev : '', adapterPort: a ? a.port : '' };\n}\nfunction turnOn() {\n  var rows = cleanRows(), e = Logic.check(rows);\n  if (e) { toast(e, true); renderHero(); return; }\n  var p = payload(); if (!p.adapter) { toast('Plug in an adapter and pick it first.', true); renderHero(); return; }\n  act('trunk', p, '\\u2014 Turning the trunk on: ' + p.show + ' on ' + p.adapterPort).then(function (r) {\n    if (r.ok) { S.applied = JSON.stringify(S.rows); toast('Trunk is on'); } else toast(r.error || 'Could not turn the trunk on - see Activity', true);\n    if (!r.ok) $('act').open = true;\n    renderShows(); renderHero(); refreshAdapters(true);\n  });\n}\nfunction turnOff() {\n  var p = payload(); if (!p.adapter) p.adapter = S.settings.adapter;\n  act('normal', p, '\\u2014 Turning the trunk off').then(function (r) {\n    if (r.ok) toast('Adapter is back to normal'); else { toast(r.error || 'Could not turn it off - see Activity', true); $('act').open = true; }\n    renderShows(); renderHero(); refreshAdapters(true);\n  });\n}\nfunction refreshAdapters(quiet) { call('adapters').then(function (r) { S.adapters = r.adapters || []; renderAdapters(); renderHero(); if (!quiet) toast(S.adapters.length ? 'Found ' + S.adapters.length + ' adapter' + (S.adapters.length > 1 ? 's' : '') : 'No wired adapter found'); }); }\n\nfunction saveShow() {\n  var rows = cleanRows(), e = Logic.check(rows); if (e) return toast(e, true);\n  var sh = cur(), name = $('showName').value.trim() || 'Untitled show';\n  var go = function (personName) {\n    sh.obj.show = name;\n    var obj = Logic.merge(sh.obj, rows, personName);\n    var file = sh.file || Logic.fileName(name);\n    act('saveShow', { file: file, obj: obj }).then(function (r) {\n      if (!r.ok) return toast(r.error || 'Could not save', true);\n      sh.obj = obj; sh.file = r.file || file; sh.dirty = false; sh.renamed = false;\n      if (personName) S.person = personName;\n      toast('Saved'); render();\n    });\n  };\n  if (S.person || !rows.some(function (r) { return r.ip; })) return go(S.person);\n  sheet('Who are these IPs for?', 'Saving them as a person lets you pick them next time.', [{ label: 'Person', placeholder: 'e.g. Dwain - MacBook Pro' }]).then(function (v) { if (v) go(v[0] || ''); });\n}\n\n// ===================== events =====================\n$('trunkSwitch').onchange = function () {\n  if (S.busy) { this.checked = !this.checked; return; }\n  if (this.checked) turnOn();\n  else sheet('Turn the trunk off?', 'The VLANs are removed and the adapter goes back to DHCP (internet). Your show stays saved.').then(function (ok) { if (ok) turnOff(); else renderHero(); });\n};\n$('applyBtn').onclick = turnOn;\n$('person').onchange = function () {\n  var v = this.value;\n  if (v === '+new') {\n    sheet('Add a person', 'Their IPs use the last number on every network.', [{ label: 'Name', placeholder: 'e.g. Programmer' }, { label: 'Last number of their IPs', placeholder: 'e.g. 195' }]).then(function (r) {\n      if (!r || !r[0]) return renderPeople();\n      var h = parseInt(r[1], 10); if (!(h >= 1 && h <= 254)) { toast('The last number must be 1-254', true); return renderPeople(); }\n      var sh = cur(); sh.obj.people = (sh.obj.people || []).filter(function (p) { return p.name !== r[0]; }).concat([{ name: r[0], host: h }]);\n      S.person = r[0]; S.rows = Logic.rowsFor(sh.obj, S.person); sh.dirty = true; render();\n    });\n    return;\n  }\n  S.person = v; if (v) S.rows = Logic.rowsFor(cur().obj, v); renderNets(); markDirty();\n};\n$('adapter').onchange = updateDot;\n$('refresh').onclick = function () { refreshAdapters(false); };\n$('addNet').onclick = function () { var used = S.rows.map(function (r) { return +r.vlan; }), v = 10; while (used.indexOf(v) >= 0) v += 10; S.rows.push({ label: '', vlan: v, name: '', ip: '' }); renderNets(); markDirty(); var ins = $('nets').lastChild.querySelectorAll('input'); if (ins[1]) ins[1].focus(); };\n$('showName').oninput = function () { cur().renamed = true; cur().obj.show = this.value; markDirty(); };\n$('saveBtn').onclick = saveShow;\n$('revertBtn').onclick = function () { call('state').then(function (r) { var f = cur().file; S.shows = r.shows.map(function (x) { return { file: x.file, obj: x.obj, dirty: false }; }); var i = 0; S.shows.forEach(function (x, j) { if (x.file === f) i = j; }); selectShow(i); toast('Reverted'); }); };\n$('statusBtn').onclick = function () { $('act').open = true; act('status', payload(), '\\u2014 Status'); };\n$('newShow').onclick = function () {\n  sheet('New show', 'Starts with CONTROL and d3Net. Add or change networks, then turn the trunk on - saving is optional.', [{ label: 'Show name', placeholder: 'e.g. Bad Bunny Tour' }]).then(function (v) {\n    if (!v || !v[0]) return;\n    S.shows.push({ file: null, obj: Logic.blank(v[0]), dirty: true }); S.person = ''; selectShow(S.shows.length - 1, true);\n    S.rows = S.rows.map(function (r) { r.ip = ''; return r; }); renderNets();\n  });\n};\n$('delShow').onclick = function () {\n  var sh = cur();\n  sheet('Delete \"' + sh.obj.show + '\"?', sh.file ? 'The show file is moved to the Trash.' : 'This show was never saved.').then(function (ok) {\n    if (!ok) return;\n    var done = function () { S.shows.splice(S.i, 1); if (!S.shows.length) S.shows.push({ file: null, obj: Logic.blank('New show'), dirty: true }); selectShow(Math.max(0, S.i - 1)); };\n    if (sh.file) act('deleteShow', { file: sh.file }).then(function (r) { if (r.ok) done(); else toast(r.error || 'Could not delete', true); }); else done();\n  });\n};\n$('importShow').onclick = function () { act('importShow', {}).then(function (r) { if (r.shows) { S.shows = r.shows.map(function (x) { return { file: x.file, obj: x.obj, dirty: false }; }); var i = 0; S.shows.forEach(function (x, j) { if (x.file === r.file) i = j; }); selectShow(i); toast('Imported'); } }); };\n$('openFolder').onclick = function () { call('openFolder'); };\n\n// ===================== start =====================\ncall('state').then(function (r) {\n  S.settings = r.settings || {}; S.adapters = r.adapters || [];\n  S.shows = (r.shows || []).map(function (x) { return { file: x.file, obj: x.obj, dirty: false }; });\n  if (!S.shows.length) S.shows.push({ file: null, obj: Logic.blank('New show'), dirty: true });\n  var i = 0; S.shows.forEach(function (x, j) { if (S.settings.show && x.obj.show === S.settings.show) i = j; });\n  if (isOn()) S.applied = JSON.stringify(S.settings.networks || []);\n  renderAdapters(); selectShow(i);\n  log('Shows folder: ' + (r.showsDir || '') + (r.version ? '   \\u00b7   Trunk Tool ' + r.version : ''));\n});\n</script>\n</body></html>\n";
var webView = null;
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
  win.title = 'Trunk Tool';
  win.minSize = $.NSMakeSize(860, 600);
  win.delegate = bridge;
  win.releasedWhenClosed = false;
  webView = $.WKWebView.alloc.initWithFrameConfiguration(rect, config);
  webView.autoresizingMask = 2 | 16;
  win.contentView = webView;
  webView.loadHTMLStringBaseURL(UI_HTML, $.NSURL.URLWithString('about:blank'));
  win.center;
  win.makeKeyAndOrderFront(null);
  nsapp.activateIgnoringOtherApps(true);
  if (standalone) nsapp.run;   // osascript needs its own run loop; the .app already has one
}

function run(argv) {
  var proc = $.NSProcessInfo.processInfo.processName.js;
  var fromCommand = proc === 'osascript';
  if (fromCommand) BUNDLED_SHOWS = parentDir(argv && argv[0] ? argv[0] : '.') + '/shows';
  else BUNDLED_SHOWS = app.pathTo(this).toString() + '/Contents/Resources/shows';
  try { seedShows(); showWindow(fromCommand); }
  catch (e) { app.displayAlert('Trunk Tool could not open its window', { message: String(e) + '\n\nPlease send this message to Dwain.' }); }
}
