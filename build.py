#!/usr/bin/env python3
"""Builds mac/TrunkTool.js and windows/ui.html from src/. Run after editing src/ files."""
import json, os, sys
root = os.path.dirname(os.path.abspath(__file__))
version = (sys.argv[1] if len(sys.argv) > 1 else open(os.path.join(root, 'VERSION')).read().strip())
html = open(os.path.join(root, 'src', 'ui.html'), encoding='utf-8').read()
mac = open(os.path.join(root, 'src', 'mac.js'), encoding='utf-8').read()
lit = json.dumps(html).replace('\u2028', '\\u2028').replace('\u2029', '\\u2029')
out = mac.replace('__UI_HTML__', lit).replace('__VERSION__', version)
open(os.path.join(root, 'mac', 'TrunkTool.js'), 'w', encoding='utf-8', newline='\n').write(out)
open(os.path.join(root, 'windows', 'ui.html'), 'w', encoding='utf-8', newline='\n').write(html)
print('built version', version)
