"""Dictation's start and done sounds (resources/sounds), our own: Python stdlib only (wave, math, array).

Usage: python3 scripts/dictation-sounds.py [OUT_DIR]   (default: resources/sounds)
Running it again makes the same files, byte for byte. Two notes 60 ms apart: up a fifth to start, the same two notes
back down to finish, the last one ringing longer. The Mac and Windows helpers play the files at full volume; the app reads the start file's length and
takes its echo out of the recording (src/main/dictation/startCue.ts), so a new start sound is just a new file.
"""
import wave, math, array, os, sys

SR = 48000
# The Mac played its old system sounds at 0.3. Baked in here, so both helpers play these at 1.0 and sound the same.
VOLUME = 0.3

def ramp_in(x, ms):
    n = int(SR * ms / 1000)
    for i in range(min(n, len(x))): x[i] *= 0.5 - 0.5 * math.cos(math.pi * i / n)
    return x

def ramp_out(x, ms):
    n = int(SR * ms / 1000)
    for i in range(min(n, len(x))): x[-1 - i] *= 0.5 - 0.5 * math.cos(math.pi * i / n)
    return x

def note(freq, tau, dur, partials=((1, 1.0, 1.0), (2, 0.18, 0.6), (3, 0.05, 0.4)), attack_ms=3.0):
    """A soft mallet-like note: a sine with two quiet overtones that die faster than it does."""
    n = int(SR * dur); x = [0.0] * n
    for k, amp, tk in partials:
        w = 2 * math.pi * freq * k / SR
        for i in range(n): x[i] += amp * math.sin(w * i) * math.exp(-i / SR / (tau * tk))
    return ramp_in(x, attack_ms)

def mix(parts, dur):
    """parts: [(offset_s, gain, samples)]"""
    out = [0.0] * int(SR * dur)
    for off, gain, x in parts:
        s = int(SR * off)
        for i, v in enumerate(x[:len(out) - s]): out[s + i] += gain * v
    return out

def write(path, x, peak):
    x = ramp_out(list(x), 12.0)
    top = max(abs(v) for v in x)
    pcm = array.array('h', (int(round(v / top * peak * 32767)) for v in x))
    pcm[0] = 0; pcm[-1] = 0
    with wave.open(path, 'wb') as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(SR); w.writeframes(pcm.tobytes())

A4, E5 = 440.0, 659.26

def sounds():
    """name: (samples, file peak at full volume). Each peak puts the loudest 100 ms (A-weighted) level with the Mac
    sounds the app played before, at their 0.3."""
    return {
        'dictation-start': (mix([(0.0, 1.0, note(A4, 0.030, 0.250)), (0.060, 0.9, note(E5, 0.037, 0.190))], 0.250), 0.165),
        'dictation-done': (mix([(0.0, 0.9, note(E5, 0.030, 0.330)), (0.060, 1.0, note(A4, 0.052, 0.270))], 0.330), 0.179),
    }

if __name__ == '__main__':
    out = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'resources', 'sounds')
    for name, (x, peak) in sounds().items():
        write(os.path.join(out, name + '.wav'), x, peak * VOLUME)
        print(name, f'{len(x) / SR * 1000:.0f} ms', 'peak', round(peak * VOLUME, 4))
