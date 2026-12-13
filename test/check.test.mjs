import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { generate, testJpeg, testPng, chunk } from '../fixtures.mjs'
import { check, supported } from '../check.mjs'
import { inspectImage } from '../image-info.mjs'

const base = resolve(import.meta.dirname, '..')
function workspace(t) {
  const root = mkdtempSync(join(base, '.check-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}
function run(...args) {
  return spawnSync(process.execPath, [join(base,'check.mjs'), ...args], { encoding: 'utf8' })
}
function files(root, name, objects) {
  const folder = join(root, name)
  mkdirSync(folder)
  for (const [filename, data] of Object.entries(objects)) writeFileSync(join(folder, filename), data)
}
const codes = report => report.issues.map(issue => issue.code)
const jpg = testJpeg()

test('demo has repeatable CLI output, valid JSON, structural issues and no absolute paths', t => {
  const root = join(workspace(t), 'demo')
  generate(root)
  assert.throws(() => generate(root), { code:'EEXIST' })
  const good = run(join(root, 'pass'), '--slots', '2', '--locales', 'en-US,fr-FR', '--size', '2556x1179')
  assert.equal(good.status, 0)
  assert.match(good.stdout, /PASS.*4 images/)
  const args = [join(root, 'issues'), '--slots', '2', '--locales', 'en-US,fr-FR,de-DE', '--json']
  const result = run(...args)
  assert.equal(result.status, 1)
  assert.equal(result.stderr, '')
  assert.equal(result.stdout.includes(root), false)
  const report = JSON.parse(result.stdout)
  assert.equal(report.ok, false)
  assert.deepEqual(codes(report), ['alpha','duplicate-slot','unlisted-size','missing-locale','missing-slot'])
  assert.equal(run(...args).stdout, result.stdout)
})

test('bad arguments, missing release folders and scanner limits return 2 without pretending to pass', t => {
  const root = workspace(t)
  for (const args of [
    [], [root,'--slots','11'], [root,'--size','9999x9999'], [root,'--slots','1','--skip-slots'],
    [root,'--locales','en-US,en_us'], [root,'--slots','1','--slots','1'], [join(root,'absent')]
  ]) {
    const result = run(...args, '--json')
    assert.equal(result.status, 2)
    assert.ok(JSON.parse(result.stdout).error)
  }
  for (let i=0; i<101; i++) mkdirSync(join(root, String(i)))
  assert.equal(run(root).status, 2)
})

test('size presets work in either orientation and separate target, mixed and unknown sizes', t => {
  const root = workspace(t)
  for (const size of supported) {
    const [a,b] = size.split('x').map(Number)
    for (const [width,height] of [[a,b],[b,a]]) {
      const info = inspectImage(testJpeg(width, height))
      assert.deepEqual([info.width,info.height],[width,height])
    }
  }
  files(root, 'en-GB', { '01_a.jpeg':jpg, '2-store.JPG':testJpeg(2048,2732) })
  assert.deepEqual(codes(check([root])), ['mixed-sizes'])
  assert.deepEqual(codes(check([root, '--size','1179x2556'])), ['target-size'])
  assert.deepEqual(codes(check([root, '--size','2048x2732', '--slots', '1'])), ['target-size','extra-slot'])
})

test('PNG checks distinguish hidden alpha, tRNS and genuine RGB', () => {
  const small = { width:9, height:7 }
  assert.equal(inspectImage(testPng(small)).alpha, false)
  assert.equal(inspectImage(testPng({ ...small, alpha:true })).alpha, true)
  assert.equal(inspectImage(testPng({ ...small, transparent:true })).alpha, true)
  assert.throws(() => inspectImage(testPng({ ...small, filter:6 })), /filter/)
  const png = testPng(small)
  const add = extra => Buffer.concat([png.subarray(0,33), extra, png.subarray(33)])
  assert.throws(() => inspectImage(add(chunk('acTL'))), /Animated/)
  assert.throws(() => inspectImage(add(chunk('IDAT', Buffer.from([1,2,3])))), /pixel stream/)
  assert.throws(() => inspectImage(png.subarray(0,-12)), /Incomplete/)
  png[25] = 6
  assert.throws(() => inspectImage(png), /CRC/)
})

test('mislabeled and truncated images cannot hide behind good filenames', t => {
  const root = workspace(t)
  files(root, 'fr', {
    '1.png':jpg,
    '02.jpg':jpg.subarray(0,-2),
    '03.jpeg':Buffer.from('not an image'),
    '04.jpg':testJpeg(1179,2556,6)
  })
  const report = check([root])
  assert.deepEqual(codes(report), ['image','image','exif-transform','extension'])
  assert.equal(report.files.find(f => f.slot === 4).orientation, 6)
  assert.throws(() => inspectImage(testJpeg(8, 8, 0)), /orientation/)
})

test('unnumbered files need an explicit opt-out, and the ten-file cap remains', t => {
  const root = workspace(t)
  files(root, 'zh_Hant', { 'Welcome.jpg':jpg })
  assert.deepEqual(codes(check([root])), ['slot-name','missing-slot'])
  assert.equal(check([root,'--skip-slots','--locales','zh-Hant']).ok,true)
  for (let i = 0; i < 10; i++) writeFileSync(join(root,'zh_Hant','other'+i+'.jpg'),jpg)
  assert.deepEqual(codes(check([root,'--skip-slots'])), ['file-count'])
})

test('folder collisions, empty folders, nested items and nonimages remain visible', t => {
  const root = workspace(t)
  assert.deepEqual(codes(check([root])), ['no-folders'])
  files(root, 'pt_BR', { '01.jpg':jpg, 'unrelated.gif':jpg })
  files(root, 'pt-BR', { '01.jpeg':jpg })
  files(root, 'draft release', {})
  mkdirSync(join(root,'pt_BR','extra'))
  writeFileSync(join(root,'hidden.png'),jpg)
  writeFileSync(join(root,'.DS_Store'), Buffer.alloc(0))
  const result = codes(check([root]))
  for (const code of ['duplicate-locale','locale-name','file-count','root-entry','unexpected-file','non-file'])
    assert.ok(result.includes(code), code)
})

test('symlinks are not followed', { skip: process.platform === 'win32' }, t => {
  const root = workspace(t)
  files(root, 'en', { '01.jpg':jpg })
  symlinkSync('01.jpg',join(root,'en','02.jpg'))
  symlinkSync('en',join(root,'es'))
  assert.deepEqual(codes(check([root])), ['non-file','root-entry'])
  assert.equal(run(join(root,'es')).status,2)
})

test('terminal output quotes control characters in paths', { skip: process.platform === 'win32' }, t => {
  const root = workspace(t)
  files(root, 'en', { '01-bad\u001b[2J.jpg':Buffer.alloc(0) })
  const result = run(root)
  assert.equal(result.status,1)
  assert.ok(result.stdout.includes('\\u001b'))
  assert.ok(!result.stdout.includes('\u001b'))
})
