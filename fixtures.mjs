// Synthetic, deliberately plain files for exercising the checker. No app assets.
import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { crc32, deflateSync } from 'node:zlib'

export function chunk(name, payload = Buffer.alloc(0)) {
  const bytes = Buffer.alloc(12 + payload.length)
  bytes.writeUInt32BE(payload.length)
  bytes.write(name, 4, 4, 'ascii')
  payload.copy(bytes, 8)
  bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4)
  return bytes
}

export function testPng({ width = 1179, height = 2556, alpha = false, transparent = false, filter = 0 } = {}) {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = alpha ? 6 : 2
  const row = Buffer.alloc(width * (alpha ? 4 : 3) + 1)
  row.fill(Buffer.from(alpha ? [23, 66, 124, 255] : [23, 66, 124]), 1)
  row[0] = filter
  const rows = Buffer.concat(Array(height).fill(row))
  const chunks = [Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', ihdr)]
  if (transparent) chunks.push(chunk('tRNS', Buffer.from([0,23,0,66,0,124])))
  return Buffer.concat([...chunks, chunk('IDAT', deflateSync(rows)), chunk('IEND')])
}

function segment(id, payload) {
  const head = Buffer.from([255, id, 0, 0])
  head.writeUInt16BE(payload.length + 2, 2)
  return Buffer.concat([head, payload])
}

// A constant gray baseline JPEG. Each 8×8 block needs only zero DC and EOB.
// Both Huffman tables have one one-bit symbol, encoded by a single zero.
export function testJpeg(width = 2556, height = 1179, orientation = null) {
  const frame = Buffer.from([8,0,0,0,0,1,1,0x11,0])
  frame.writeUInt16BE(height, 1)
  frame.writeUInt16BE(width, 3)
  const huffman = Buffer.alloc(36)
  huffman[1] = huffman[19] = 1
  huffman[18] = 0x10
  const bits = Math.ceil(width / 8) * Math.ceil(height / 8) * 2
  const scan = Buffer.alloc(Math.ceil(bits / 8))
  scan[scan.length - 1] = (1 << (scan.length * 8 - bits)) - 1
  const markers = [Buffer.from([255,216])]
  if (orientation !== null) {
    const meta = Buffer.from('45786966000049492a0008000000010012010300010000000100000000000000', 'hex')
    meta.writeUInt16LE(orientation, 24)
    markers.push(segment(0xe1, meta))
  }
  return Buffer.concat([
    ...markers, segment(0xdb, Buffer.concat([Buffer.from([0]), Buffer.alloc(64,1)])),
    segment(0xc0, frame), segment(0xc4, huffman),
    segment(0xda, Buffer.from([1,1,0,0,63,0])), scan, Buffer.from([255,217])
  ])
}

export function generate(root) {
  // Refuse existing paths, even empty ones. Never merge into a real release.
  mkdirSync(root)
  const portrait = testPng()
  const landscape = testJpeg()
  for (const kind of ['pass', 'issues']) {
    mkdirSync(join(root, kind))
    for (const locale of ['en-US', 'fr-FR']) mkdirSync(join(root, kind, locale))
  }
  const put = (path, data) => writeFileSync(join(root, path), data, { flag: 'wx' })
  for (const locale of ['en-US', 'fr-FR']) {
    put('pass/' + locale + '/01-portrait.png', portrait)
    put('pass/' + locale + '/02-landscape.jpg', landscape)
  }
  put('issues/en-US/01-alpha.png', testPng({ alpha: true }))
  put('issues/en-US/02-small.png', testPng({ width: 400, height: 800 }))
  put('issues/en-US/02-copy.jpeg', landscape)
  put('issues/fr-FR/01-portrait.png', portrait)
}

if (process.argv[1] && existsSync(process.argv[1]) && pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url) {
  if (process.argv.length !== 3 || !process.argv[2] || process.argv[2].startsWith('-')) {
    console.error('Usage: node fixtures.mjs NEW_DIRECTORY')
    process.exitCode = 2
  } else {
    try {
      generate(resolve(process.argv[2]))
      console.log('Created pass/ and issues/ fixtures in the new directory.')
    } catch (e) {
      console.error(e.code === 'EEXIST' ? 'Destination exists. Choose a new directory.' : 'Unable to create the fixtures.')
      process.exitCode = 2
    }
  }
}
