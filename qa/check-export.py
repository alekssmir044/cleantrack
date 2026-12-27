"""Optional developer check. Python 3 + ffprobe on PATH. Reads local MP3 or ZIP, never writes originals."""
import argparse
import json
import shutil
import subprocess
import tempfile
import zipfile
from pathlib import Path, PurePosixPath


def check_mp3(file, args):
    raw = subprocess.check_output([
        'ffprobe', '-v', 'error', '-show_entries',
        'stream=codec_type,codec_name,bit_rate,sample_rate,channels:format=duration:format_tags',
        '-of', 'json', str(file)
    ])
    record = json.loads(raw)
    streams = record['streams']
    if len(streams) != 1 or streams[0]['codec_name'] != 'mp3':
        raise ValueError(f'Expected a single MP3 stream without cover art, got {streams}')
    s = streams[0]
    duration = float(record['format']['duration'])
    if int(s.get('bit_rate', 0)) != 320000 or int(s['sample_rate']) not in (44100, 48000):
        raise ValueError(f'Unexpected MP3 properties {s}')
    if args.duration is not None and abs(duration - args.duration) > .12:
        raise ValueError(f'Duration {duration}s differs from {args.duration}s')
    tags = {k.lower() for k in record['format'].get('tags', {})}
    copied = tags & {'title','artist','album','album_artist','comment','track','genre','lyrics','date'}
    if copied:
        raise ValueError(f'Found tags {copied}')
    # Walk MPEG-1 Layer III frames. A possible Xing/Info header is allowed on frame zero.
    frames = 0
    with file.open('rb') as f:
        header = f.read(10)
        if header[:3] == b'ID3':
            size = sum((b & 127) << shift for b,shift in zip(header[6:10], (21,14,7,0)))
            f.seek(10 + size + (10 if header[5] & 16 else 0))
        else:
            f.seek(0)
        while True:
            buf = f.read(4)
            if not buf:
                break
            if len(buf) != 4 or buf[0] != 255 or (buf[1] & 254) != 250:
                raise ValueError(f'Unexpected data at frame {frames}')
            kbps = (0,32,40,48,56,64,80,96,112,128,160,192,224,256,320,0)[buf[2] >> 4]
            rate = (44100,48000,32000,0)[(buf[2] >> 2) & 3]
            if not kbps or rate != int(s['sample_rate']):
                raise ValueError(f'Invalid frame {frames}')
            remaining = 144000 * kbps // rate + ((buf[2] >> 1) & 1) - 4
            data = f.read(remaining)
            if len(data) != remaining:
                raise ValueError(f'Short frame {frames}')
            if kbps != 320 and not (frames == 0 and (b'Info' in data[:56] or b'Xing' in data[:56])):
                raise ValueError(f'Expected 320 kbps at frame {frames}, got {kbps}')
            frames += 1
    if not frames:
        raise ValueError('No frames')
    print(f"OK  {frames} frames  320 kbps  {s['sample_rate']} Hz  {s['channels']} ch  {duration:.3f} s")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('file', type=Path)
    parser.add_argument('--duration', type=float, help='expected seconds for each MP3')
    parser.add_argument('--count', type=int, help='expected number of MP3 entries in a ZIP')
    args = parser.parse_args()
    if args.file.suffix.lower() == '.mp3':
        check_mp3(args.file, args)
        return
    with zipfile.ZipFile(args.file) as z, tempfile.TemporaryDirectory() as tmp:
        entries = [e for e in z.infolist() if not e.is_dir()]
        names = [e.filename.casefold() for e in entries]
        if len(set(names)) != len(names) or any(PurePosixPath(n).is_absolute() or '..' in PurePosixPath(n).parts or chr(92) in n for n in names):
            raise ValueError('Duplicate or unsafe names')
        songs = [e for e in entries if e.filename.lower().endswith('.mp3')]
        if not songs or (args.count is not None and len(songs) != args.count):
            raise ValueError(f'Found {len(songs)} MP3 entries')
        if z.testzip() is not None:
            raise ValueError('Bad ZIP CRC')
        path = Path(tmp)/'track.mp3'
        for item in songs:
            print(item.filename)
            with z.open(item) as src, path.open('wb') as out:
                shutil.copyfileobj(src, out)
            check_mp3(path, args)
        print(f'ZIP OK  {len(songs)} MP3, {len(entries) - len(songs)} other entries')


if __name__ == '__main__':
    main()
