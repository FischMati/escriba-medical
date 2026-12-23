"""Run production payload/lifecycle/router/navigation against platform boundary doubles."""
from pathlib import Path
import argparse,json,subprocess,tempfile
parser=argparse.ArgumentParser()
parser.add_argument('--disable-macro-sandbox',action='store_true')
args=parser.parse_args()
root=Path(__file__).resolve().parents[1]
with tempfile.TemporaryDirectory(prefix='recording-activity-') as tmp:
 out=Path(tmp)
 state=out/'RecordingState.swift'
 state.write_text((root/'YogurtKit/Sources/YogurtKit/Recording/RecordingState.swift').read_text().split('/// What the Summary pane')[0])
 shared=root/'RecordingShared'
 for name,files in [
  ('activity',[state,shared/'RecordingActivityState.swift',shared/'RecordingActivityLifecycle.swift',root/'Yogurt/Recording/RecordingCommands.swift',root/'Tests/RecordingActivityCheck.swift']),
  ('navigation',[shared/'RecordingLink.swift',root/'Yogurt/Recording/RecordingNavigation.swift',root/'Tests/RecordingNavigationCheck.swift'])]:
  binary=out/name
  flags=['-Xfrontend','-disable-sandbox'] if args.disable_macro_sandbox else []
  subprocess.run(['xcrun','swiftc','-swift-version','6','-strict-concurrency=complete',*flags,'-module-cache-path',str(out/'cache'),*map(str,files),'-o',str(binary)],check=True)
  subprocess.run([str(binary)],check=True)
strings=json.loads((root/'Yogurt/Localizable.xcstrings').read_text())['strings']
for key in ['Stop recording','Pause or resume recording','Open Yogurt','Open Yogurt to start recording.','Allow Live Activities for Yogurt in Settings.','Show transcript on the Lock Screen','Start recording','Start or stop recording']:
 assert set(strings[key]['localizations'])==set(strings['Recording']['localizations']),key
 assert len(strings[key]['localizations'])==32
 assert all(v['stringUnit']['value'] for v in strings[key]['localizations'].values())
print('PASS: Live Activity and shortcut strings cover all 32 locales')
phrases=json.loads((root/'Yogurt/AppShortcuts.xcstrings').read_text())['strings']
for key,entry in phrases.items():
 assert set(entry['localizations'])==set(strings['Recording']['localizations']),key
 assert all(v['stringUnit']['value'].count('${applicationName}')==1 for v in entry['localizations'].values()),key
print('PASS: App Shortcut phrases name Yogurt in all 32 locales')
