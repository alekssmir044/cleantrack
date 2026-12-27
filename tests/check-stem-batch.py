"""Verify the ZIP produced by tests/browser/stem-batch.mjs without extracting files.

python3 tests/check-stem-batch.py > test-output/stems-batch-audio.json
"""
from array import array
from collections import Counter
from hashlib import sha256
import json
from math import cos, hypot, isfinite, pi, sin, sqrt
from pathlib import Path
import subprocess
import sys
from unicodedata import normalize
import zipfile


ROOT = Path('test-output')
ZIP = ROOT/'stems-batch-all.zip'
RATE = 44100
LAYERS = ('Вокал', 'Инструментал')
# Source name, expected archive basename, channel count, duration before MP3 padding.
CONTROLS = [
    ('Дубль.mp3', 'Дубль', 1, 2),
    ('Дубль.M4A', 'Дубль (2)', 2, 4),
    ('Стерео.flac', 'Стерео', 2, 12),
    ('Проверка 48 кГц.mp3', 'Проверка 48 кГц', 2, 12),
]


def decode(data, name, channels, seconds):
    # MPEG-1 Layer III. Verify every bitrate, sample rate, channel mode and
    # frame boundary, including the final frame. This also rejects tags.
    pos = count = 0
    while pos < len(data):
        h = data[pos:pos+4]
        assert len(h) == 4 and h[0] == 255 and h[1] & 254 == 250, (name, pos)
        assert h[2] >> 4 == 14 and (h[2] >> 2) & 3 == 0, (name, pos)
        assert (1 if h[3] >> 6 == 3 else 2) == channels, (name, pos)
        pos += 144 * 320000 // RATE + ((h[2] >> 1) & 1)
        count += 1
    assert pos == len(data), (name, 'truncated frame')
    # This encoder adds one frame of delay plus less than one frame of padding.
    assert 1152 <= count*1152 - seconds*RATE < 2304, (name, count)
    raw = subprocess.check_output([
        'ffmpeg', '-nostdin', '-v', 'error', '-xerror', '-f', 'mp3', '-i', 'pipe:0',
        '-f', 'f32le', 'pipe:1'], input=data)
    pcm = array('f', raw)
    if sys.byteorder != 'little':
        pcm.byteswap()
    assert len(pcm) == count*1152*channels and all(map(isfinite, pcm)), name
    return count, pcm


def level(samples, hz):
    # Two full seconds away from encoder edges. Magnitude is delay-independent.
    window = samples[RATE:3*RATE]
    step = 2*pi*hz/RATE
    return 2*hypot(sum(x*cos(i*step) for i, x in enumerate(window)),
                   sum(x*sin(i*step) for i, x in enumerate(window))) / len(window)


def main():
    summary = json.loads((ROOT/'stems-batch-summary.json').read_text(encoding='utf-8'))
    assert (summary['jobs'], summary['ready'], summary['reused'], len(summary['errors'])) == (102, 100, 96, 2)
    assert [(s['name'], s['channels'], s['frames']) for s in summary['samples']] == [
        (name, channels, seconds*RATE) for name, _, channels, seconds in CONTROLS]
    # The invalid M4A and empty FLAC must consume neither a pair nor a suffix.
    cases = [(base, channels, seconds) for _, base, channels, seconds in CONTROLS]
    for suffix in range(3, 99):
        base = 'дубль' if suffix % 2 else 'Дубль'
        cases.append((f'{base} ({suffix})', 1, 2))
    expected = [f'{base} — {layer}.mp3' for base, _, _ in cases for layer in LAYERS]
    duration_counts = Counter()
    controls, first, digests = [], [], set()
    frame_total = repeated = mono = 0
    with zipfile.ZipFile(ZIP) as archive:
        assert archive.namelist() == expected
        assert len({normalize('NFKC', s).casefold() for s in archive.namelist()}) == 200
        assert all(e.compress_type == zipfile.ZIP_STORED for e in archive.infolist())
        assert archive.testzip() is None
        for i, (base, channels, seconds) in enumerate(cases):
            entries = []
            if i < 4:
                details = dict(name=base, channels=channels, seconds=seconds)
            for j, layer in enumerate(LAYERS):
                name = expected[2*i+j]
                data = archive.read(name)
                frames, pcm = decode(data, name, channels, seconds)
                duration_counts[(seconds, frames)] += 1
                frame_total += frames
                mono += channels == 1
                entries.append(data)
                digest = sha256(data).hexdigest()
                digests.add(digest)
                if i < 4:
                    rms = sqrt(sum(x*x for x in pcm)/len(pcm))
                    details[layer] = dict(sha256=digest, rms=rms)
                    if channels == 2 and j == 1:
                        tones = []
                        for c, (wanted, other) in enumerate(((253, 461), (461, 253))):
                            x = pcm[c::2]
                            own, cross = level(x, wanted), level(x, other)
                            assert own > .025 and own > 4*cross, (name, c, own, cross)
                            if seconds == 12:
                                assert abs(own-.07) < .004 and cross < .001, (name, c, own, cross)
                            tones.append(dict(hz=wanted, amplitude=own, oppositeFrequency=cross))
                        details['backgroundTones'] = tones
            assert entries[0] != entries[1], base
            if i == 0:
                first = entries
            if i >= 4:
                assert entries == first, base
                repeated += 1
            else:
                voice, backing = (details[key]['rms'] for key in LAYERS)
                # Only the 4 s ALAC fixture contains speech. The other three
                # are isolated test signals expected on the backing track.
                assert backing > .01 and (voice > backing if seconds == 4 else voice < .01*backing), base
                controls.append(details)
    assert repeated == 96 and len(digests) == 8
    assert mono == 194 and duration_counts == {(2, 78): 194, (4, 155): 2, (12, 461): 4}
    print(json.dumps(dict(
        zipBytes=ZIP.stat().st_size, crc=True, order=True, uniqueNames=200,
        pairs=len(cases), repeatedPairsByteIdentical=repeated, distinctAudioFiles=len(digests),
        decodedMp3=sum(duration_counts.values()), mpegFrames=frame_total,
        sampleRate=RATE, cbrKbps=320, mono=mono, stereo=len(expected)-mono,
        durations=[dict(sourceSeconds=sec, secondsWithPadding=n*1152/RATE, files=files)
                   for (sec, n), files in sorted(duration_counts.items())],
        controls=controls), ensure_ascii=False, indent=2, allow_nan=False))


if __name__ == '__main__':
    main()
