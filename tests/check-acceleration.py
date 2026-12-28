"""Compare CleanTrack CPU and accelerated WAV exports of the same unclipped input.

Run: python3 tests/check-acceleration.py release/Разделение test-output
Requires FFmpeg. Use identical edits when both directories contain a result.
Exit status is 1 on numerical or file errors. Metrics never realign the audio.
"""
import argparse
from array import array
import json
from math import log10, sqrt
from pathlib import Path
import subprocess
import sys
import wave


NAMES = {'vocals': 'Вокал', 'instrumental': 'Инструментал', 'result': 'С правками'}
# Regression limits for the same model and sample positions. Allow numerical
# differences between kernels. The two stems should still sum to the mix
# within a few rounding steps of 24-bit PCM when neither stem clips.
LIMITS = dict(minCorrelation=.9999, maxLevelChangeDb=.1, maxRelativeRms=.01,
              maxErrorPeak=.01, maxSumPeak=4 / 2**23, noiseFloor=1e-5)


def files(folder):
    found = {}
    for key, title in NAMES.items():
        matches = [p for p in (folder/f'stems-{key}.wav', folder/f'{title}.wav') if p.is_file()]
        if len(matches) > 1:
            raise ValueError(f'{folder}: ambiguous {key} WAV files')
        if matches:
            found[key] = matches[0]
        elif key != 'result':
            raise ValueError(f'{folder}: missing stems-{key}.wav or {title}.wav')
    return found


def decode(path, expected):
    try:
        with wave.open(str(path), 'rb') as wav:
            shape = (wav.getnframes(), wav.getnchannels())
            frames, channels = shape
            if wav.getframerate() != 44100 or wav.getsampwidth() != 3 or channels not in (1, 2) or not frames:
                raise ValueError(f'{path}: expected nonempty mono/stereo 44.1 kHz PCM24')
            if expected and shape != expected:
                raise ValueError(f'{path}: frames/channels {shape}, expected {expected}')
    except (EOFError, wave.Error) as e:
        raise ValueError(f'{path}: invalid WAV header') from e
    pcm = array('f', subprocess.check_output([
        'ffmpeg', '-v', 'error', '-nostdin', '-xerror', '-i', str(path.resolve()),
        '-map', '0:a:0', '-f', 'f32le', '-'], stderr=subprocess.PIPE))
    if sys.byteorder != 'little':
        pcm.byteswap()
    if len(pcm) != frames * channels:
        raise ValueError(f'{path}: decoded length differs from WAV header')
    return [pcm[c::channels] for c in range(channels)]


def lag(x, y):
    # A positive lag means the accelerated version is late. Probe across
    # the whole recording, preferring zero for periodic or tied matches.
    radius = min(64, len(x)//4)
    sample = range(radius, len(x)-radius, max(1, len(x)//2048))
    return min(range(-radius, radius+1), key=lambda d: (
        sum((x[i]-y[i+d])**2 for i in sample), abs(d)))


def compare(x, y, is_sum):
    xx = yy = xy = error = peak = 0.
    n = len(x)
    for a, b in zip(x, y):
        xx += a*a
        yy += b*b
        xy += a*b
        error += (a-b)**2
        peak = max(peak, abs(a-b))
    ref, actual, rms = sqrt(xx/n), sqrt(yy/n), sqrt(error/n)
    # Normalized cross-correlation at zero lag. For near-silence only
    # absolute error is meaningful, even when the devices differ by 1 LSB.
    corr = change = delay = None
    checks = {'peak': peak <= LIMITS['maxErrorPeak'],
              'rms': rms <= max(LIMITS['noiseFloor'], ref*LIMITS['maxRelativeRms'])}
    if ref > LIMITS['noiseFloor'] and actual:
        corr = min(1., xy/sqrt(xx*yy))
        change = 20*log10(actual/ref)
        delay = lag(x, y) if peak else 0
        checks.update(correlation=corr >= LIMITS['minCorrelation'],
                      level=abs(change) <= LIMITS['maxLevelChangeDb'], lag=delay == 0)
    if is_sum:
        checks['sumPeak'] = peak <= LIMITS['maxSumPeak']
    return dict(cpuRms=ref, acceleratedRms=actual, levelChangeDb=change, correlation=corr,
                lagFrames=delay, errorRms=rms, errorPeak=peak,
                failed=[name for name, ok in checks.items() if not ok])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('cpu', type=Path)
    parser.add_argument('accelerated', type=Path)
    args = parser.parse_args()
    sources = [files(args.cpu), files(args.accelerated)]
    voice = decode(sources[0]['vocals'], None)
    shape = (len(voice[0]), len(voice))
    vocals = [voice, decode(sources[1]['vocals'], shape)]
    backing = [decode(src['instrumental'], shape) for src in sources]
    metrics = {}
    for layer, pair in [('vocals', vocals), ('instrumental', backing)]:
        metrics[layer] = [compare(x, y, False) for x, y in zip(*pair)]
    # Reuse the vocal buffers for the two sums after measuring each stem.
    for mix, instrumental in zip(vocals, backing):
        for x, y in zip(mix, instrumental):
            for i, b in enumerate(y):
                x[i] += b
    metrics['sum'] = [compare(x, y, True) for x, y in zip(*vocals)]
    if all('result' in src for src in sources):
        edited = [decode(src['result'], shape) for src in sources]
        metrics['result'] = [compare(x, y, False) for x, y in zip(*edited)]
    ok = not any(c['failed'] for channels in metrics.values() for c in channels)
    return dict(ok=ok, frames=shape[0], channels=shape[1], sampleRate=44100,
                editsCompared='result' in metrics, limits=LIMITS, layers=metrics)


if __name__ == '__main__':
    try:
        report = main()
    except subprocess.CalledProcessError as e:
        report = dict(ok=False, error=e.stderr.decode(errors='replace').strip() or str(e))
    except (OSError, ValueError) as e:
        report = dict(ok=False, error=str(e) or type(e).__name__)
    print(json.dumps(report, indent=2, ensure_ascii=False, allow_nan=False))
    sys.exit(0 if report['ok'] else 1)
