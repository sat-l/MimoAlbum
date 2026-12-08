import { describe, expect, it } from 'vitest'
import { FolderError, folderProblem, folderProblemText } from '../../src/shared/library'
import {
  fromExifTags,
  fromProbe,
  mediaKindFromPath,
  normalizeGps,
  parseExifDateTime,
  parseIso6709,
  parseVideoCreationTime
} from '@shared/media'

describe('mediaKindFromPath', () => {
  it('detects photos, videos and RAW across path styles', () => {
    expect(mediaKindFromPath('C:\\Users\\me\\Pictures\\IMG_0001.JPG')).toBe('photo')
    expect(mediaKindFromPath('/home/me/clip.MOV')).toBe('video')
    expect(mediaKindFromPath('raw/DSC_1.nef')).toBe('photo')
    expect(mediaKindFromPath('notes.txt')).toBeNull()
    expect(mediaKindFromPath('.jpg')).toBeNull()
  })
})

describe('parseExifDateTime', () => {
  it('parses dates with and without a time zone', () => {
    expect(parseExifDateTime('2023:07:14 18:32:05', '+02:00')).toEqual({ iso: '2023-07-14T18:32:05.000+02:00', hasTimeZone: true })
    expect(parseExifDateTime('2023:07:14 18:32:05')).toEqual({ iso: '2023-07-14T18:32:05.000', hasTimeZone: false })
    expect(parseExifDateTime('2023:07:14 18:32:05.12', '-0330')?.iso).toBe('2023-07-14T18:32:05.120-03:30')
  })

  it('rejects zero, impossible and malformed dates', () => {
    for (const bad of ['0000:00:00 00:00:00', '2023:02:30 10:00:00', '2023:13:01 10:00:00', '2023:01:01 25:00:00', '', 'garbage', 42, null]) {
      expect(parseExifDateTime(bad)).toBeNull()
    }
  })

  it('accepts leap days and ignores a bad offset', () => {
    expect(parseExifDateTime('2024:02:29 08:15:00')?.iso).toBe('2024-02-29T08:15:00.000')
    expect(parseExifDateTime('2024:02:29 08:15:00', '+99:00')?.hasTimeZone).toBe(false)
  })
})

describe('parseVideoCreationTime', () => {
  it('parses UTC times and drops camera zero dates', () => {
    expect(parseVideoCreationTime('2024-03-01T10:20:30.000000Z')).toBe('2024-03-01T10:20:30.000Z')
    expect(parseVideoCreationTime('1904-01-01T00:00:00Z')).toBeNull()
    expect(parseVideoCreationTime('1970-01-01T00:00:00Z')).toBeNull()
    expect(parseVideoCreationTime('nope')).toBeNull()
  })
})

describe('GPS', () => {
  it('parses ISO 6709 strings with and without altitude', () => {
    expect(parseIso6709('+48.8584+002.2945/')).toEqual({ lat: 48.8584, lon: 2.2945 })
    expect(parseIso6709('-33.8568+151.2153+005.000/')).toEqual({ lat: -33.8568, lon: 151.2153, alt: 5 })
    expect(parseIso6709('north')).toBeNull()
  })

  it('rejects out-of-range points and null island', () => {
    expect(normalizeGps(91, 0)).toBeNull()
    expect(normalizeGps(0, 181)).toBeNull()
    expect(normalizeGps(0, 0)).toBeNull()
    expect(normalizeGps(Number.NaN, 1)).toBeNull()
  })
})

describe('fromExifTags', () => {
  it('prefers DateTimeOriginal, then CreateDate, then ModifyDate', () => {
    expect(fromExifTags({ DateTimeOriginal: '0000:00:00 00:00:00', CreateDate: '2020:01:01 00:00:00', ModifyDate: '2021:01:01 00:00:00' }).capturedAt?.iso)
      .toBe('2020-01-01T00:00:00.000')
    expect(fromExifTags({ ModifyDate: '2021:01:01 00:00:00' }).capturedAt?.iso).toBe('2021-01-01T00:00:00.000')
    expect(fromExifTags({}).capturedAt).toBeNull()
  })

  it('handles orientation, text cleanup and below-sea-level altitude', () => {
    const f = fromExifTags({ Orientation: 9, Make: ' Canon\0 ', Model: '', latitude: 31.5, longitude: 35.5, GPSAltitude: 430, GPSAltitudeRef: 1 })
    expect(f.orientation).toBe(1)
    expect(f.make).toBe('Canon')
    expect(f.model).toBeNull()
    expect(f.gps).toEqual({ lat: 31.5, lon: 35.5, alt: -430 })
  })

  it('survives missing input', () => {
    expect(fromExifTags(undefined)).toEqual({ orientation: 1, capturedAt: null, make: null, model: null, gps: null })
  })
})

describe('fromProbe', () => {
  it('applies rotation and reads Apple QuickTime tags first', () => {
    const v = fromProbe({
      streams: [{ codec_type: 'audio' }, { codec_type: 'video', width: 1920, height: 1080, side_data_list: [{ rotation: -90 }] }],
      format: {
        duration: '12.3456',
        tags: {
          creation_time: '2024-01-01T00:00:00Z',
          'com.apple.quicktime.creationdate': '2024-01-01T09:00:00+09:00',
          'com.apple.quicktime.location.ISO6709': '+35.6586+139.7454+010.000/',
          'com.apple.quicktime.make': 'Apple',
          'com.apple.quicktime.model': 'iPhone 15'
        }
      }
    })
    expect(v).toEqual({
      width: 1080,
      height: 1920,
      durationSec: 12.346,
      capturedAt: '2024-01-01T00:00:00.000Z',
      gps: { lat: 35.6586, lon: 139.7454, alt: 10 },
      make: 'Apple',
      model: 'iPhone 15'
    })
  })

  it('returns nulls for garbage', () => {
    expect(fromProbe('x')).toEqual({ width: null, height: null, durationSec: null, capturedAt: null, gps: null, make: null, model: null })
  })
})

describe('folderProblem', () => {
  it.each([
    ['ENOENT', 'missing'], ['ENODEV', 'missing'], ['EACCES', 'no-permission'], ['EPERM', 'no-permission'],
    ['ENOTDIR', 'not-a-folder'], ['EIO', 'unreadable'], [undefined, 'unreadable']
  ])('%s -> %s', (code, problem) => {
    expect(folderProblem(Object.assign(new Error('x'), { code }))).toBe(problem)
  })
  it('keeps the problem of a FolderError and explains each one', () => {
    expect(folderProblem(new FolderError('no-permission', '/x'))).toBe('no-permission')
    for (const p of ['missing', 'no-permission', 'not-a-folder', 'unreadable'] as const) expect(folderProblemText(p).length).toBeGreaterThan(10)
  })
})
