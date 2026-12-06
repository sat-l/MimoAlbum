#!/usr/bin/env python3
"""Generates small, license-free media fixtures for metadata tests.

Requires: Python 3, Pillow, pillow-heif, ffmpeg (with libx264) on PATH.
Run from the repo root:  python3 scripts/generate_media_fixtures.py
Outputs go to tests/fixtures/media/ and are committed. The expected values
live in tests/fixtures/media/expected.json, which the tests read.
"""
import json
import os
import struct
import subprocess
import tempfile
import zlib
from fractions import Fraction

from PIL import Image, ImageDraw
from PIL.TiffImagePlugin import IFDRational
import pillow_heif

pillow_heif.register_heif_opener()
OUT = os.path.join('tests', 'fixtures', 'media')
EXIF_IFD, GPS_IFD = 0x8769, 0x8825


def picture(w=64, h=48, color=(70, 130, 200)):
    img = Image.new('RGB', (w, h), color)
    ImageDraw.Draw(img).rectangle([4, 4, w // 2, h // 2], fill=(240, 200, 60))  # marks the top-left
    return img


def dms(value):
    value = abs(value)
    d = int(value)
    m = int((value - d) * 60)
    s = round((value - d - m / 60) * 3600, 2)
    return (IFDRational(d, 1), IFDRational(m, 1), IFDRational(Fraction(s).limit_denominator(100)))


def exif(date=None, offset=None, make=None, model=None, orientation=None, gps=None, ifd0_date=None):
    e = Image.Exif()
    if make: e[0x010F] = make
    if model: e[0x0110] = model
    if orientation: e[0x0112] = orientation
    if ifd0_date: e[0x0132] = ifd0_date
    sub = e.get_ifd(EXIF_IFD)
    if date: sub[0x9003] = date
    if offset: sub[0x9011] = offset
    if gps:
        lat, lon, alt = gps
        g = e.get_ifd(GPS_IFD)
        g[1] = 'N' if lat >= 0 else 'S'
        g[2] = dms(lat)
        g[3] = 'E' if lon >= 0 else 'W'
        g[4] = dms(lon)
        g[5] = b'\x00'
        g[6] = IFDRational(Fraction(alt).limit_denominator(10))
    return e


def add_png_exif(path, e):
    """Pillow does not always write PNG eXIf chunks, so insert one before IDAT."""
    data = open(path, 'rb').read()
    tiff = e.tobytes()
    if tiff.startswith(b'Exif\x00\x00'):
        tiff = tiff[6:]
    chunk = struct.pack('>I', len(tiff)) + b'eXIf' + tiff + struct.pack('>I', zlib.crc32(b'eXIf' + tiff))
    i = data.index(b'IDAT') - 4
    open(path, 'wb').write(data[:i] + chunk + data[i:])


def ffmpeg(*args):
    subprocess.run(['ffmpeg', '-v', 'error', '-y', *args], check=True)


def video(name, rotation=None, creation=None, location=None, fmt='mp4'):
    with tempfile.TemporaryDirectory() as tmp:
        raw = os.path.join(tmp, f'raw.{fmt}')
        ffmpeg('-f', 'lavfi', '-i', 'testsrc=size=64x48:rate=10', '-t', '1', '-c:v', 'libx264',
               '-pix_fmt', 'yuv420p', '-x264-params', 'threads=1', '-fflags', '+bitexact',
               '-map_metadata', '-1', raw)
        args = []
        if rotation is not None:
            args += ['-display_rotation', str(rotation)]
        args += ['-i', raw, '-c', 'copy', '-map_metadata', '-1', '-fflags', '+bitexact']
        if creation: args += ['-metadata', f'creation_time={creation}']
        if location: args += ['-metadata', f'location={location}']
        ffmpeg(*args, os.path.join(OUT, name))


def main():
    os.makedirs(OUT, exist_ok=True)
    expected = {}

    def save(name, img, exp, **kw):
        img.save(os.path.join(OUT, name), **kw)
        expected[name] = exp

    # Full EXIF, rotated 90 degrees (orientation 6), Paris, with a time zone.
    save('photo-full.jpg', picture(), {
        'kind': 'photo', 'width': 48, 'height': 64, 'orientation': 6,
        'capturedAt': '2023-07-14T18:32:05.000+02:00', 'capturedAtSource': 'exif',
        'make': 'Canon', 'model': 'EOS R6', 'lat': 48.8584, 'lon': 2.2945, 'alt': 35
    }, exif=exif('2023:07:14 18:32:05', '+02:00', 'Canon', 'EOS R6', 6, (48.8584, 2.2945, 35)), quality=80)

    # No metadata at all: falls back to the file time.
    save('photo-no-exif.jpg', picture(color=(200, 80, 80)), {
        'kind': 'photo', 'width': 64, 'height': 48, 'orientation': 1,
        'capturedAtSource': 'file', 'make': None, 'lat': None
    }, quality=80)

    # Invalid DateTimeOriginal: falls back to the IFD0 DateTime (no time zone, so local time).
    save('photo-bad-date.jpg', picture(color=(80, 200, 80)), {
        'kind': 'photo', 'width': 64, 'height': 48, 'orientation': 1,
        'capturedAt': '2021-01-02T03:04:05.000', 'capturedAtSource': 'exif', 'make': 'Nikon'
    }, exif=exif('0000:00:00 00:00:00', make='Nikon', model='D750', ifd0_date='2021:01:02 03:04:05'), quality=80)

    # PNG and WebP with EXIF; WebP has a southern/western GPS position.
    save('photo-exif.png', picture(color=(30, 30, 30)), {
        'kind': 'photo', 'width': 64, 'height': 48, 'orientation': 1,
        'capturedAt': '2020-05-06T07:08:09.000', 'capturedAtSource': 'exif'
    })
    add_png_exif(os.path.join(OUT, 'photo-exif.png'), exif('2020:05:06 07:08:09'))
    save('photo-exif.webp', picture(color=(100, 100, 30)), {
        'kind': 'photo', 'width': 64, 'height': 48, 'orientation': 1,
        'capturedAt': '2019-12-31T23:59:59.000-03:00', 'capturedAtSource': 'exif',
        'lat': -22.9519, 'lon': -43.2105
    }, exif=exif('2019:12:31 23:59:59', '-03:00', gps=(-22.9519, -43.2105, 700)), quality=80)

    # HEIC like a phone makes it, Sydney.
    save('photo-phone.heic', picture(color=(10, 120, 120)), {
        'kind': 'photo', 'width': 64, 'height': 48,
        'capturedAt': '2024-02-29T08:15:00.000+11:00', 'capturedAtSource': 'exif',
        'make': 'Apple', 'model': 'iPhone 15', 'lat': -33.8568, 'lon': 151.2153
    }, exif=exif('2024:02:29 08:15:00', '+11:00', 'Apple', 'iPhone 15', gps=(-33.8568, 151.2153, 5)), quality=50)

    # Broken and empty files must not crash the import.
    with open(os.path.join(OUT, 'photo-no-exif.jpg'), 'rb') as f:
        good = f.read()
    with open(os.path.join(OUT, 'broken-exif.jpg'), 'wb') as f:
        # A valid JPEG with a garbage APP1 "Exif" segment inserted after SOI.
        junk = b'Exif\x00\x00II*\x00' + bytes(range(256)) * 2
        f.write(good[:2] + b'\xff\xe1' + (len(junk) + 2).to_bytes(2, 'big') + junk + good[2:])
    expected['broken-exif.jpg'] = {'kind': 'photo', 'width': 64, 'height': 48, 'capturedAtSource': 'file'}
    with open(os.path.join(OUT, 'corrupt.jpg'), 'wb') as f:
        f.write(b'this is not a jpeg' * 10)
    expected['corrupt.jpg'] = {'kind': 'photo', 'capturedAtSource': 'file', 'hasErrors': True}
    open(os.path.join(OUT, 'empty.jpg'), 'wb').close()
    expected['empty.jpg'] = {'kind': 'photo', 'capturedAtSource': 'file', 'hasErrors': True}

    # Videos: phone-style rotation and location tags.
    video('video-rotated.mp4', rotation=90, creation='2024-03-01T10:20:30.000000Z', location='+48.8584+002.2945/')
    expected['video-rotated.mp4'] = {
        'kind': 'video', 'width': 48, 'height': 64, 'durationSec': 1,
        'capturedAt': '2024-03-01T10:20:30.000Z', 'capturedAtSource': 'video', 'lat': 48.8584, 'lon': 2.2945
    }
    video('video-phone.mov', creation='2022-08-09T16:00:00.000000Z', location='-33.8568+151.2153+005.000/', fmt='mov')
    expected['video-phone.mov'] = {
        'kind': 'video', 'width': 64, 'height': 48, 'durationSec': 1,
        'capturedAt': '2022-08-09T16:00:00.000Z', 'capturedAtSource': 'video', 'lat': -33.8568, 'lon': 151.2153
    }
    video('video-no-meta.mp4')
    expected['video-no-meta.mp4'] = {'kind': 'video', 'width': 64, 'height': 48, 'capturedAtSource': 'file'}

    with open(os.path.join(OUT, 'expected.json'), 'w') as f:
        json.dump(expected, f, indent=2, sort_keys=True)
        f.write('\n')
    print(f'Wrote {len(expected)} fixtures to {OUT}')


if __name__ == '__main__':
    main()
