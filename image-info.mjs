// Binary inspection only. JPEG entropy is skipped, never decoded into pixels.
import { crc32, inflateSync } from 'node:zlib'

const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
const exif = Buffer.from('Exif\0\0')

function requireThat(ok, reason) {
  if (!ok) throw new Error(reason)
}

function checkDimensions(width, height) {
  requireThat(width && height && width <= 8192 && height <= 8192 && width * height <= 16_000_000,
    'Dimensions are empty or outside the 8192 px / 16 MP inspection limit.')
}

// Read only the first image directory. Thumbnail orientation does not describe the screenshot.
function orientation(tiff) {
  const bad = 'Cannot read EXIF orientation. Re-export without metadata.'
  const order = tiff.toString('latin1', 0, 2)
  requireThat(tiff.length >= 8 && ['II', 'MM'].includes(order), bad)
  const u16 = n => order === 'II' ? tiff.readUInt16LE(n) : tiff.readUInt16BE(n)
  const u32 = n => order === 'II' ? tiff.readUInt32LE(n) : tiff.readUInt32BE(n)
  const start = u32(4)
  requireThat(u16(2) === 42 && start >= 8 && start + 2 <= tiff.length, bad)
  const count = u16(start)
  requireThat(start + 2 + 12 * count <= tiff.length, bad)
  let result = null
  for (let i = 0; i < count; i++) {
    const pos = start + 2 + 12 * i
    if (u16(pos) !== 0x112) continue
    requireThat(result === null && u16(pos + 2) === 3 && u32(pos + 4) === 1, bad)
    result = u16(pos + 8)
    requireThat(result >= 1 && result <= 8, bad)
  }
  return result
}

function checkRows(parts, { width, height }, channels, depth, interlace) {
  const passes = interlace
    ? [[0,0,8,8], [4,0,8,8], [0,4,4,8], [2,0,4,4], [0,2,2,4], [1,0,2,2], [0,1,1,2]]
    : [[0,0,1,1]]
  const layout = []
  let expected = 0
  for (const [x, y, dx, dy] of passes) {
    const cols = Math.ceil((width - x) / dx)
    const rows = Math.ceil((height - y) / dy)
    if (cols <= 0 || rows <= 0) continue
    const stride = 1 + Math.ceil(cols * channels * depth / 8)
    expected += rows * stride
    layout.push({ rows, stride })
  }
  requireThat(expected <= 96 * 1024 * 1024, 'PNG pixel stream exceeds the 96 MiB inspection limit.')
  const compressed = Buffer.concat(parts)
  let decoded
  try {
    decoded = inflateSync(compressed, { info: true, maxOutputLength: expected })
  } catch {
    throw new Error('Unreadable or oversized PNG pixel stream.')
  }
  requireThat(decoded.buffer.length === expected && decoded.engine.bytesWritten === compressed.length,
    'PNG pixel stream length disagrees with the header.')
  let pos = 0
  for (const { rows, stride } of layout) {
    for (let i = 0; i < rows; i++, pos += stride)
      requireThat(decoded.buffer[pos] <= 4, 'Invalid PNG row filter.')
  }
}

function png(data) {
  const result = { format: 'png', alpha: false, orientation: null }
  const parts = []
  const depths = { 0:[1,2,4,8,16], 2:[8,16], 3:[1,2,4,8], 4:[8,16], 6:[8,16] }
  let depth, mode, interlace, palette = 0, sawExif = false, closed = false
  let pos = 8
  for (let n = 0; n < 8192 && pos + 12 <= data.length; n++) {
    const end = pos + 8 + data.readUInt32BE(pos)
    requireThat(end + 4 <= data.length, 'Truncated PNG chunk.')
    const type = data.toString('latin1', pos + 4, pos + 8)
    const chunk = data.subarray(pos + 8, end)
    requireThat(/^[A-Za-z]{4}$/.test(type) && crc32(data.subarray(pos + 4, end)) === data.readUInt32BE(end),
      'Invalid PNG chunk name or CRC.')
    if (n === 0) {
      requireThat(type === 'IHDR' && chunk.length === 13, 'Expected a PNG header.')
      result.width = chunk.readUInt32BE()
      result.height = chunk.readUInt32BE(4)
      checkDimensions(result.width, result.height)
      depth = chunk[8]
      mode = chunk[9]
      interlace = chunk[12]
      requireThat(depths[mode]?.includes(depth) && !chunk[10] && !chunk[11] && interlace <= 1,
        'Invalid PNG color depth or encoding.')
      result.alpha = mode === 4 || mode === 6
    } else if (type === 'IDAT') {
      requireThat(!closed && (mode !== 3 || palette), 'Broken PNG data sequence or missing palette.')
      parts.push(chunk)
    } else {
      if (parts.length) closed = true
      if (type === 'IEND') {
        requireThat(parts.length && !chunk.length && end + 4 === data.length, 'Invalid PNG ending.')
        checkRows(parts, result, {0:1, 2:3, 3:1, 4:2, 6:4}[mode], depth, interlace)
        return result
      }
      if (type === 'PLTE') {
        palette = chunk.length / 3
        requireThat(!parts.length && palette > 0 && Number.isInteger(palette) && palette <= 256,
          'Invalid PNG palette.')
      } else if (type === 'tRNS') {
        requireThat(!parts.length && !result.alpha && (
          (mode === 0 && chunk.length === 2) || (mode === 2 && chunk.length === 6) ||
          (mode === 3 && chunk.length > 0 && chunk.length <= palette)
        ), 'Invalid PNG transparency data.')
        result.alpha = true
      } else if (type === 'eXIf') {
        requireThat(!sawExif, 'Multiple PNG EXIF blocks.')
        result.orientation = orientation(chunk)
        sawExif = true
      } else if (['acTL', 'fcTL', 'fdAT'].includes(type)) {
        throw new Error('Animated PNG is outside this checker. Supply one still image.')
      } else {
        requireThat(/^[a-z]/.test(type), 'Unexpected critical PNG chunk.')
      }
    }
    pos = end + 4
  }
  throw new Error('Incomplete PNG or more than 8192 chunks.')
}

function jpeg(data) {
  const result = { format: 'jpg', alpha: false, orientation: null }
  let pos = 2, scans = 0, sawExif = false, hasHuffman = false, hasQuant = false, components
  for (let n = 0; pos < data.length && n < 8192; n++) {
    requireThat(data[pos] === 255, 'Broken JPEG marker sequence.')
    while (data[pos] === 255) pos++
    const marker = data[pos++]
    if (marker === 0xd9) {
      requireThat(scans && pos === data.length, 'Missing JPEG scan or trailing data.')
      return result
    }
    requireThat(marker && marker !== 0xd8 && pos + 2 <= data.length, 'Invalid JPEG marker.')
    const len = data.readUInt16BE(pos)
    requireThat(len >= 2 && pos + len <= data.length, 'Truncated JPEG segment.')
    const chunk = data.subarray(pos + 2, pos + len)
    pos += len
    if (marker === 0xe1 && chunk.subarray(0, 6).equals(exif)) {
      requireThat(!sawExif, 'Multiple JPEG EXIF blocks.')
      result.orientation = orientation(chunk.subarray(6))
      sawExif = true
    } else if (marker === 0xc4) {
      requireThat(chunk.length >= 18, 'Invalid JPEG Huffman table.')
      hasHuffman = true
    } else if (marker === 0xdb) {
      requireThat(chunk.length >= 65, 'Invalid JPEG quantization table.')
      hasQuant = true
    } else if (marker >= 0xc0 && marker <= 0xcf) {
      components = chunk[5]
      requireThat(!result.width && [0xc0, 0xc2].includes(marker) && chunk[0] === 8 &&
        [1,3].includes(components) && chunk.length === 6 + 3 * components,
        'Use an 8-bit baseline or progressive JPEG with one or three components.')
      result.height = chunk.readUInt16BE(1)
      result.width = chunk.readUInt16BE(3)
      checkDimensions(result.width, result.height)
    } else if (marker === 0xda) {
      requireThat(hasQuant && hasHuffman && chunk[0] && chunk[0] <= components &&
        chunk.length === 4 + 2 * chunk[0], 'Incomplete JPEG scan header.')
      scans++
      const start = pos
      while (pos < data.length) {
        if (data[pos] !== 255) { pos++; continue }
        const next = data[pos + 1]
        if (next === 0 || (next >= 0xd0 && next <= 0xd7)) pos += 2
        else break
      }
      requireThat(pos > start, 'Empty JPEG image scan.')
    } else {
      requireThat((marker >= 0xe0 && marker <= 0xef) || marker === 0xfe || marker === 0xdd,
        'Unsupported JPEG segment. Use a standard still JPEG.')
    }
  }
  throw new Error('Missing JPEG end marker or more than 8192 segments.')
}

export function inspectImage(data) {
  if (data.subarray(0, 8).equals(signature)) return png(data)
  if (data[0] === 255 && data[1] === 216) return jpeg(data)
  throw new Error('File signature is neither PNG nor JPEG.')
}
