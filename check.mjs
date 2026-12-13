#!/usr/bin/env node
import { closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readSync, readdirSync, realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { inspectImage } from './image-info.mjs'

// Selected pairs from App Store Connect, checked 2026-12-13.
// https://developer.apple.com/help/app-store-connect/reference/app-information/screenshot-specifications/
export const supported = [
  '1179x2556', '1206x2622', '1260x2736', '1290x2796', '1320x2868',
  '1242x2688', '1284x2778', '1080x2340', '1125x2436', '1170x2532',
  '2048x2732', '2064x2752'
]
const usage = [
  'Usage: node check.mjs FOLDER [options]',
  '  FOLDER contains locale directories such as en-US/01-home.png.',
  '  --size 1179x2556     Require one exact pixel pair in either orientation.',
  '  --locales en-US,fr   Require these folders. Additional locales are allowed.',
  '  --slots 3            Expect positions 1 through 3 in every locale (1–10).',
  '  --skip-slots         Accept unnumbered images. Still check file counts.',
  '  --json               Emit one JSON object.',
  '  --help               Show this message.',
  '',
  'Default: one supported size per run and matching numbered positions in all locales.',
  'Sizes: ' + supported.join(', '),
  'Exit codes: 0 clean, 1 issues, 2 usage, access or job limit error.'
].join('\n')
const pair = (w, h) => [Math.min(w,h), Math.max(w,h)].join('x')
const plural = (n, word) => n + ' ' + word + (n === 1 ? '' : 's')

function localeCode(text) {
  const match = /^([a-z]{2,3})(?:[-_]([a-z]{4}))?(?:[-_]([a-z]{2}|[0-9]{3}))?$/i.exec(text)
  if (!match) return null
  const [, language, script, region] = match
  return [language.toLowerCase(), script && script[0].toUpperCase() + script.slice(1).toLowerCase(),
    region?.toUpperCase()].filter(Boolean).join('-')
}

function argumentsFor(args) {
  let parsed
  try {
    parsed = parseArgs({ args, allowPositionals: true, tokens: true, options: {
      size: { type: 'string' }, locales: { type: 'string' }, slots: { type: 'string' },
      'skip-slots': { type: 'boolean' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' }
    } })
  } catch {
    throw new Error('Invalid or incomplete option. See --help.')
  }
  const { values, tokens, positionals } = parsed
  const names = tokens.filter(t => t.kind === 'option').map(t => t.name)
  if (new Set(names).size !== names.length) throw new Error('Pass each option only once.')
  if (values.help) return { help: true }
  if (positionals.length !== 1 || !positionals[0]) throw new Error('Choose one release folder. See --help.')
  if (values.slots !== undefined && (!/^([1-9]|10)$/.test(values.slots) || values['skip-slots']))
    throw new Error('Use --slots 1 through 10 or --skip-slots, separately.')
  let size = null
  if (values.size !== undefined) {
    const match = /^(\d{4})[xX×](\d{4})$/.exec(values.size)
    size = match && pair(Number(match[1]), Number(match[2]))
    if (!supported.includes(size)) throw new Error('Unknown size preset. See --help for supported pairs.')
  }
  const locales = values.locales === undefined ? [] : values.locales.split(',').map(s => localeCode(s.trim()))
  if (locales.includes(null) || new Set(locales).size !== locales.length || locales.length > 100)
    throw new Error('Use up to 100 distinct short locale codes, such as en-US,fr,zh-Hant.')
  return { root: resolve(positionals[0]), settings: {
    size, locales, slots: Number(values.slots) || null, skipSlots: !!values['skip-slots']
  } }
}

function entries(folder) {
  let items
  try {
    const stat = lstatSync(folder)
    if (!stat.isDirectory()) throw new Error()
    items = readdirSync(folder, { withFileTypes: true })
  } catch {
    throw new Error('Cannot read the selected directory or a locale directory. Use readable, non-symlink folders.')
  }
  return items.filter(item => !item.isFile() || !['.DS_Store', 'Thumbs.db', 'desktop.ini'].includes(item.name))
    .sort((a,b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
}

function readImage(path) {
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0))
  try {
    const before = fstatSync(fd)
    if (!before.isFile() || before.size > 32 * 1024 * 1024)
      throw new Error('Expected a regular file of at most 32 MiB.')
    const data = Buffer.alloc(before.size)
    for (let n = 0; n < data.length;) {
      const read = readSync(fd, data, n, data.length - n, n)
      if (!read) throw new Error('Unexpected end of file. Check for a concurrent edit.')
      n += read
    }
    const after = fstatSync(fd)
    if (after.size !== before.size || after.mtimeMs !== before.mtimeMs)
      throw new Error('File changed while reading. Finish saving your images and rerun.')
    return inspectImage(data)
  } finally {
    closeSync(fd)
  }
}

export function check(args) {
  const { root, settings, help } = argumentsFor(args)
  if (help) return { help: usage }
  const issues = [], files = [], folders = []
  const seen = new Map(), sizes = new Set()
  const issue = (code, path, message) => issues.push({ code, path, message })
  let highest = 1, total = 0
  function scan(file, folder, slots) {
    const path = folder.name + '/' + file.name
    const entry = { path, locale: folder.locale, slot: null }
    files.push(entry)
    if (!settings.skipSlots) {
      const token = /^(0?[1-9]|10)(?=[._ -])/.exec(file.name)
      if (!token) issue('slot-name', path, 'Start the filename with a position from 01 to 10, such as 01-home.png.')
      else {
        entry.slot = Number(token[1])
        highest = Math.max(highest, entry.slot)
        if (slots.has(entry.slot)) issue('duplicate-slot', path, 'Another file uses position ' + entry.slot + '.')
        slots.add(entry.slot)
        if (settings.slots && entry.slot > settings.slots)
          issue('extra-slot', path, 'Position exceeds the requested ' + settings.slots + ' slots.')
      }
    }
    let info
    try {
      info = readImage(join(root, folder.name, file.name))
    } catch (e) {
      issue('image', path, e.code || e instanceof RangeError ? 'Cannot safely read this image.' : e.message)
      return
    }
    Object.assign(entry, info)
    const ext = file.name.split('.').pop().toLowerCase().replace('jpeg','jpg')
    if (info.format !== ext) issue('extension', path, 'Encoded format is ' + info.format + '. Fix the extension.')
    if (info.alpha) issue('alpha', path, 'PNG includes an alpha channel or transparency chunk. Flatten and re-export.')
    if (info.orientation && info.orientation !== 1)
      issue('exif-transform', path, 'EXIF orientation ' + info.orientation + '. Bake the transform into pixels before checking again.')
    const key = pair(info.width, info.height)
    if (!supported.includes(key)) issue('unlisted-size', path, 'Encoded ' + key + ' is outside this checker’s preset list.')
    else sizes.add(key)
    if (settings.size && key !== settings.size)
      issue('target-size', path, 'Expected ' + settings.size + ' in either orientation. Found ' + info.width + 'x' + info.height + '.')
  }

  const top = entries(root)
  if (top.length > 100) throw new Error('More than 100 entries at the top level. Split this job.')
  for (const dir of top) {
    if (!dir.isDirectory()) {
      issue('root-entry', dir.name, 'Expected a locale directory. Files and symbolic links are not scanned at this level.')
      continue
    }
    const name = dir.name
    const locale = localeCode(name)
    if (!locale) issue('locale-name', name, 'Use a short locale label, such as en-US or zh-Hant.')
    else if (seen.has(locale)) issue('duplicate-locale', name, 'Another folder has the same normalized locale ' + locale + '.')
    else seen.set(locale, name)
    const folder = { name, locale, count: 0, slots: [] }
    folders.push(folder)
    const candidates = entries(join(root, name))
    total += candidates.length
    if (total > 1000) throw new Error('More than 1,000 entries across locale folders. Split this job.')
    const slots = new Set()
    for (const file of candidates) {
      const path = name + '/' + file.name
      if (!file.isFile()) issue('non-file', path, 'Skipped a link, nested directory or non-regular file.')
      else if (!/\.(png|jpe?g)$/i.test(file.name)) issue('unexpected-file', path, 'Only PNG, JPG and JPEG files are inspected.')
      else {
        folder.count++
        scan(file, folder, slots)
      }
    }
    folder.slots = [...slots].sort((a,b) => a - b)
    if (folder.count < 1 || folder.count > 10)
      issue('file-count', name, 'Expected 1–10 image files in this size group. Found ' + folder.count + '.')
  }
  if (!folders.length) issue('no-folders', '.', 'Add a locale subfolder containing screenshots.')
  for (const code of settings.locales) if (!seen.has(code)) issue('missing-locale', code, 'Required locale folder is absent.')
  if (!settings.size && sizes.size > 1)
    issue('mixed-sizes', '.', 'Multiple supported sizes found. Check one size per run or set --size.')
  if (!settings.skipSlots) {
    settings.slots ??= highest
    for (const folder of folders) {
      for (let slot = 1; slot <= settings.slots; slot++)
        if (!folder.slots.includes(slot)) issue('missing-slot', folder.name, 'Missing position ' + slot + '.')
    }
  }
  return {
    version: 1, ok: !issues.length, settings,
    summary: { folders: folders.length, images: files.length, issues: issues.length },
    folders, files, issues
  }
}

function quote(path) {
  return JSON.stringify(path).replace(/[\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/g,
    c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'))
}

function main(args) {
  const json = args.includes('--json')
  try {
    const report = check(args)
    if (report.help) {
      console.log(json ? JSON.stringify(report) : report.help)
      return
    }
    if (json) console.log(JSON.stringify(report, null, 2))
    else {
      for (const { path, code, message } of report.issues) console.log('[' + code + '] ' + quote(path) + '  ' + message)
      const { images, folders, issues } = report.summary
      console.log([report.ok ? 'PASS' : 'CHECK', plural(images, 'image'), plural(folders, 'folder'), plural(issues, 'issue')].join('  |  '))
    }
    process.exitCode = report.ok ? 0 : 1
  } catch (e) {
    const error = e.code ? 'Unable to complete the check.' : e.message
    if (json) console.log(JSON.stringify({ version: 1, ok: false, error }))
    else console.error('ERROR  ' + error)
    process.exitCode = 2
  }
}

if (process.argv[1] && existsSync(process.argv[1]) && pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url)
  main(process.argv.slice(2))
