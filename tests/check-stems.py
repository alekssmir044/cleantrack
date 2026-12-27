"""Independent checks for the 11 s stereo speech + tones control in the UI test.

Run from the project root with Python 3, ffprobe and FFmpeg. The optional
argument points to another copy of the same original recording. Prints JSON.
"""
import argparse
from array import array
import json
from math import cos, exp, hypot, isfinite, log10, pi, sin, sqrt
from pathlib import Path
import subprocess
import sys
import zipfile


RATE = 44100
PULSES = (.45, 2.4, 8.94)
OUT = Path('test-output')
LAYERS = ('vocals', 'instrumental', 'result')


def decode(path, kind=None):
    info = json.loads(subprocess.check_output([
        'ffprobe', '-v', 'error', '-show_streams', '-show_format', '-of', 'json', str(path)]))
    stream, = info['streams']
    assert stream['channels'] == 2 and int(stream['sample_rate']) == RATE, path
    if kind:
        assert not stream.get('tags') and not info['format'].get('tags'), path
        assert abs(float(info['format']['duration']) - 11) < .12, path
    if kind == 'wav':
        assert stream['codec_name'] == 'pcm_s24le' and stream['bits_per_sample'] == 24, path
    if kind == 'mp3':
        assert stream['codec_name'] == 'mp3' and int(stream['bit_rate']) == 320000, path
        # Check every MPEG-1 Layer III frame, not just the average bitrate.
        data = path.read_bytes()
        pos = 0
        while pos < len(data):
            h = data[pos:pos+4]
            assert len(h) == 4 and h[0] == 255 and h[1] & 254 == 250, (path, pos)
            assert h[2] & 252 == 224 and h[3] >> 6 != 3, (path, pos)
            pos += 144 * 320000 // RATE + ((h[2] >> 1) & 1)
        assert pos == len(data), path
    samples = array('f', subprocess.check_output([
        'ffmpeg', '-nostdin', '-v', 'error', '-xerror', '-i', str(path),
        '-map', '0:a:0', '-f', 'f32le', '-']))
    if sys.byteorder != 'little':
        samples.byteswap()
    assert len(samples) % 2 == 0 and all(map(isfinite, samples)), path
    return samples[::2], samples[1::2]


def db(ratio):
    return round(20 * log10(max(1e-12, abs(ratio))), 3)


def dot(x, y):
    return sum(a*b for a, b in zip(x, y))


def correlation(x, y):
    return dot(x, y) / sqrt(dot(x, x) * dot(y, y))


def component(x, hz):
    w = 2*pi*hz/RATE
    return 2*hypot(sum(v*cos(w*i) for i, v in enumerate(x)),
                   sum(v*sin(w*i) for i, v in enumerate(x))) / len(x)


def separation(mix, voice, backing, hz):
    # Known isolated inputs from the control generator. The speech reference
    # is the decoded mix less this synthetic background, including AAC error.
    n = len(mix)
    background = array('d', (.045*sin(2*pi*hz*i/RATE) for i in range(n)))
    burst = [.14*sin(2*pi*90*i/RATE)*exp(-32*i/RATE) for i in range(round(.09*RATE))]
    gains = []
    for at in PULSES:
        p = round(at*RATE)
        residual = [backing[p+i]-background[p+i] for i in range(len(burst))]
        gains.append(dot(residual, burst)/dot(burst, burst))
        for i, v in enumerate(burst):
            background[p+i] += v
    speech = array('d', (m-b for m, b in zip(mix, background)))
    residual_power = sum((x-y)**2 for x, y in zip(backing, background))
    residual_db = db(sqrt(residual_power/dot(speech, speech)))
    tone_db = db(component(backing, hz)/.045)
    speech_corr = correlation(voice, speech)
    result = dict(toneHz=hz, toneGainDb=tone_db, vocalTrackToneDb=db(component(voice, hz)/.045),
                  pulseGainDb=[db(g) for g in gains], speechCorrelation=round(speech_corr, 8),
                  speechGainDb=db(dot(voice, speech)/dot(speech, speech)),
                  instrumentalResidualVsSpeechDb=residual_db)
    assert residual_db < -14 and speech_corr > .97 and abs(result['speechGainDb']) < 2, result
    assert abs(tone_db) < 2 and result['vocalTrackToneDb'] < -10, result
    assert all(.5 < g < 2 for g in gains), result
    return result


def intervals(track):
    spans = []
    for start, end in sorted((m['start'], m['end']) for m in track['marks']):
        assert type(start) is int and type(end) is int and 0 <= start < end <= track['frames']
        if spans and start <= spans[-1][1]:
            spans[-1][1] = max(spans[-1][1], end)
        else:
            spans.append([start, end])
    assert spans and sum(b-a for a, b in spans) < track['frames']
    return spans


def check_wav(mix, voice, backing, edited, cuts):
    n = len(mix)
    assert len(voice) == len(backing) == len(edited) == n
    total = peak = 0.
    for x, v, b in zip(mix, voice, backing):
        error = abs(x - v - b)
        total += error**2
        peak = max(peak, error)
    # Independently compare every edited sample with the decoded source and
    # the isolated instrumental, including the 8 ms equal-boundary transitions.
    gain = array('d', [0.]) * n
    for a, b in cuts:
        gain[a:b] = array('d', [1.]) * (b-a)
        fade = min(round(.008*RATE), (b-a-1)//2)
        for i in range(fade):
            weight = sin(.5*pi*i/fade)**2
            if a > 0:
                gain[a+i] = weight
            if b < n:
                gain[b-1-i] = weight
    outside = inside = transition = changed = 0.
    for x, y, b, w in zip(mix, edited, backing, gain):
        if w == 0:
            outside = max(outside, abs(x-y))
        elif w == 1:
            inside = max(inside, abs(b-y))
            changed += (x-y)**2
        else:
            transition = max(transition, abs(y - (x*(1-w) + b*w)))
    result = dict(sumRms=sqrt(total/n), sumPeak=peak, outsidePeak=outside,
                  interiorPeak=inside, transitionPeak=transition)
    # Allow a few PCM24 steps for separate quantization and decoder rounding.
    assert max(result.values()) <= 4/2**23, result
    assert changed > .01, 'The edit must affect a non-silent part of the vocal.'
    return result


def check_mp3(wav, mp3):
    n = len(wav[0])
    padding = len(mp3[0])-n
    assert 0 <= padding < RATE*.12, padding
    # The bursts break the periodic ambiguity of the test tones. Measure
    # three independent lags, then compare the entire aligned stereo export.
    delays = []
    for at in PULSES:
        p = round(at*RATE)
        probe = range(p-4000, p+6200, 79)
        delays.append(min(range(padding+1), key=lambda d: sum(
            (x[i]-y[i+d])**2 for x, y in zip(wav, mp3) for i in probe)))
    assert max(delays)-min(delays) <= 1, delays
    d = sorted(delays)[1]
    correlations, errors = [], []
    for x, y in zip(wav, mp3):
        aligned = y[d:d+n]
        correlations.append(round(correlation(x, aligned), 9))
        errors.append(db(sqrt(sum((a-b)**2 for a, b in zip(x, aligned))/dot(x, x))))
    result = dict(delayFrames=delays, correlation=correlations, errorDb=errors)
    assert min(correlations) > .995 and max(errors) < -26, result
    return result


def check_pair(filename, ext):
    with zipfile.ZipFile(OUT/filename) as archive:
        assert archive.testzip() is None
        names = archive.namelist()
        assert len(names) == 2, names
        assert Path(names[0]).suffix == ext
        stem = names[0].removesuffix(' — Вокал'+ext)
        assert stem and '/' not in stem and chr(92) not in stem and '..' not in stem
        assert names == [stem+' — Вокал'+ext, stem+' — Инструментал'+ext], names
        for name, layer in zip(names, LAYERS[:2]):
            assert archive.read(name) == (OUT/('stems-'+layer+ext)).read_bytes(), name
        return dict(format=ext[1:], entries=len(names), identical=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', nargs='?', type=Path, default=Path('release/Проверка M4A/До.m4a'))
    mix = decode(parser.parse_args().source)
    track = json.loads((OUT/'stems-track.json').read_text(encoding='utf-8'))
    assert track['channels'] == 2 and track['frames'] == len(mix[0]) == 11*RATE
    cuts = intervals(track)
    wav = {layer: decode(OUT/f'stems-{layer}.wav', 'wav') for layer in LAYERS}
    checks = dict(frames=track['frames'], sampleRate=RATE, cuts=cuts, wav=[], separation=[], mp3={})
    for c, hz in enumerate((253, 461)):
        voice, backing, result = [wav[layer][c] for layer in LAYERS]
        checks['wav'].append(check_wav(mix[c], voice, backing, result, cuts))
        checks['separation'].append(separation(mix[c], voice, backing, hz))
    for layer in LAYERS:
        checks['mp3'][layer] = check_mp3(wav[layer], decode(OUT/f'stems-{layer}.mp3', 'mp3'))
    checks['pairs'] = [check_pair('stems-pair.zip', '.wav'), check_pair('stems-pair-mp3.zip', '.mp3')]
    print(json.dumps(checks, indent=2, allow_nan=False))


if __name__ == '__main__':
    main()
