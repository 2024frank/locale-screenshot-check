# Locale Screenshot Check

A free, read-only command-line check for localized App Store screenshots. Find a missing French frame, a duplicate slot or an invisible PNG alpha channel before sending a folder to a release manager.

Requires Node.js 22.15+ or a newer LTS release. No package installation, network access, sign-in, analytics or uploads. The checker reads the selected folder and writes its report to the terminal. Reports contain relative paths, so treat CI logs as private if your filenames are sensitive.

## Try a reproducible example

Run from this directory. The optional generator creates two small, synthetic sets in a **new** destination. It refuses existing paths. The second check intentionally returns exit code 1.

```sh
node fixtures.mjs ./demo
node check.mjs ./demo/pass --size 1179x2556 --locales en-US,fr-FR --slots 2
node check.mjs ./demo/issues --locales en-US,fr-FR,de-DE --slots 2
```

```text
[alpha] "en-US/01-alpha.png"  PNG includes an alpha channel or transparency chunk. Flatten and re-export.
[duplicate-slot] "en-US/02-small.png"  Another file uses position 2.
[unlisted-size] "en-US/02-small.png"  Encoded 400x800 is outside this checker’s preset list.
[missing-locale] "de-DE"  Required locale folder is absent.
[missing-slot] "fr-FR"  Missing position 2.
CHECK  |  4 images  |  2 folders  |  5 issues
```

The alpha example looks solid. All its alpha samples are fully opaque, but the channel is still encoded. The passing files are flat-color fixtures for testing the checks. Use actual app screens for a real submission.

## Check a release

Run once per intended pixel pair. Place numbered screenshots directly inside their locale folders.

```text
release/
  en-US/
    01-home.png
    02-editor.jpg
  fr-FR/
    01-accueil.png
    02-editeur.jpeg
```

```sh
node check.mjs ./release --size 1179x2556 --slots 2 --locales en-US,fr-FR
node check.mjs ./release --skip-slots
node check.mjs ./release --locales en-US,fr-FR --slots 2 --json > report.json
```

Keep the report outside the release folder. For continuous integration, specify both `--slots` and `--locales`. Otherwise a frame missing from **every** folder or a completely missing language may leave no evidence to detect.

| Option | Behavior |
| --- | --- |
| `--size 1179x2556` | Require that pair in either orientation. Without this option, mixing multiple supported pairs in one run is flagged. |
| `--locales en-US,fr-FR` | Require these folders. Extra locales are checked too. Language, optional script and optional region labels are normalized for matching, so `pt_BR` and `pt-BR` collide. |
| `--slots 3` | Expect positions 1 through 3 for each locale. The default extends through the highest recognized position across folders. |
| `--skip-slots` | Accept arbitrary filenames and skip position checks. Image counts and binary checks still run. Mutually exclusive with `--slots`. |
| `--json` | Print one JSON object. The `files` array includes detected format, stored width and height, alpha and EXIF orientation when readable. `issues` lists a stable code, relative path or expected locale, and explanation. |
| `--help` | List switches and supported pixel pairs. |

A position is `1` through `10`, optionally zero-padded to two digits, followed by a dot, dash, space or underscore. `01.png` and `1-home.jpg` occupy the same slot. File extensions are case-insensitive. A broken image still occupies its named slot and gets a separate image issue.

| Exit | Meaning |
| --- | --- |
| 0 | All selected checks passed. |
| 1 | The report lists one or more issues, including unreadable individual images. |
| 2 | The job could not complete because of invalid arguments, folder access or scan limits. In JSON mode, check `error`. |

## Apple requirements and local checks

Checked **December 13, 2026** against Apple’s [screenshot specifications](https://developer.apple.com/help/app-store-connect/reference/app-information/screenshot-specifications/) and [upload instructions](https://developer.apple.com/help/app-store-connect/manage-app-information/upload-app-previews-and-screenshots/). Apple lists one to ten screenshots per device size, accepts PNG and JPEG, and disallows alpha channels and transparency. Apple can scale screenshots for other displays in some cases. Check the current requirements for your supported devices before submitting.

The checker covers a **subset** of Apple's pixel pairs. Reverse either pair for landscape.

| Family | Short edge × long edge |
| --- | --- |
| iPhone, Dynamic Island | 1179×2556, 1206×2622, 1260×2736, 1290×2796, 1320×2868 |
| iPhone, Face ID | 1080×2340, 1125×2436, 1170×2532, 1242×2688, 1284×2778 |
| iPad, 13-inch | 2048×2732, 2064×2752 |

Numbering, matching locale coverage, folder names and one pixel pair per run are local release conventions. An unlisted size may be valid for a different display. The checker does not verify supported language codes, required device families, translation, image content, color appearance or review approval.

## Inspection limits

- PNG checks include the signature, chunk CRCs, alpha modes, `tRNS` transparency, bounded inflation, row lengths and filter numbers. Animated PNGs are flagged. Pixel colors and palette indices are not reconstructed.
- JPEG checks inspect 8-bit baseline or progressive frames with one or three components, segment boundaries, scan markers and the end marker. The compressed image is not fully decoded. Corrupt pixel data can still pass. Always preview the final files.
- Dimensions use stored pixels. Nonstandard EXIF orientation is flagged for review, including rotation and mirroring. The tool never modifies an image.
- Use a stable local folder. Links, nested directories, misplaced files and unsupported extensions are flagged. Regular `.DS_Store`, `Thumbs.db` and `desktop.ini` files are ignored.
- Limits are 100 top-level entries, 1,000 entries inside locale folders in total, 32 MiB per image, 8192 pixels per edge, 16 megapixels, 96 MiB of inflated PNG rows and 8192 chunks or segments per image.

Run `node --test` to exercise the fixture generator, parser and actual CLI exit codes. Tests use temporary folders inside this checkout and clean them up automatically. The code and synthetic fixtures were created with AI assistance.

## Optional visual workflow

We also make [FrameRoster](https://frameroster.vercel.app/?utm_source=github). Use its visual checker and save one repaired image at a time for free. A one-time $9 USD kit adds batch export to organized locale folders, coverage and manifest reports, and a reusable mapping. The CLI runs independently and has no paid features.
