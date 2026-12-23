"""Run the production watch recorder with audio/UI doubles and the real filesystem outbox."""
from pathlib import Path
import plistlib
import subprocess
import sys
import tempfile

ios = Path(__file__).resolve().parents[1]
def read(path):
    if '--baseline' in sys.argv:
        return subprocess.check_output(['git', 'show', f'HEAD:ios/{path}'], cwd=ios.parent, text=True)
    return (ios / path).read_text()
source = read('YogurtWatch/WatchRecorder.swift')
for line in ['@preconcurrency import AVFoundation\n', 'import SwiftUI\n', 'import WatchKit\n', 'import WatchTransfer\n']:
    assert source.count(line) == 1
    source = source.replace(line, '')
# The recording screen's meter, drawn for real: SwiftUI renders on the Mac too.
meter = read('YogurtWatch/Level.swift') + '\n' + read('YogurtWatch/LevelMeter.swift').replace('import SwiftUI\n', '')
fixture = (ios / 'Tests/WatchRecorderChecks.swift').read_text()
assert fixture.count('// PRODUCTION RECORDER') == 1
transfer = (ios / 'WatchTransfer/Sources/WatchTransfer/WatchTransfer.swift').read_text()
info = plistlib.loads((ios / 'YogurtWatch/Info.plist').read_bytes())
assert info['NSMicrophoneUsageDescription'] and 'audio' in info['UIBackgroundModes']
if '--baseline' not in sys.argv:
    assert 'AVSampleRateKey: 16000, AVNumberOfChannelsKey: 1, AVEncoderBitRateKey: 32000' in source  # AAC at 16 kHz rejects 64 kbps
    logging = source.split('private func logRecordingError')[1].split('@MainActor')[0]
    assert 'error.domain' in logging and 'error.code' in logging
    assert 'localizedDescription' not in logging and 'privacy: .private' not in logging
    assert 'underlying.domain' in logging and 'underlying.code' in logging
with tempfile.TemporaryDirectory(prefix='yogurt-watch-recorder-check-') as temporary:
    root = Path(temporary)
    swift = root / 'Check.swift'
    swift.write_text(fixture.replace('// PRODUCTION RECORDER', transfer + '\n' + meter + '\n' + source))
    executable = root / 'check'
    flags = ['-Xfrontend', '-disable-sandbox'] if '--disable-macro-sandbox' in sys.argv else []
    subprocess.run(['xcrun', 'swiftc', '-parse-as-library', '-swift-version', '6', '-strict-concurrency=complete',
                    *flags, '-module-cache-path', str(root/'module-cache'), str(swift), '-o', str(executable)], check=True)
    subprocess.run([str(executable)], check=True)
