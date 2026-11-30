# Test fixtures

Real MP3 files used by `tests/realFiles.test.ts`. Expected frame counts were
checked against MediaInfo in full-parse mode (this makes it count frames
instead of trusting a Xing header):

```bash
mediainfo --ParseSpeed=1 --Inform="Audio;%FrameCount%" fixtures/<file>
```

| File                                 | Size   | What it is                                                         | Frames   |
| ------------------------------------ | ------ | ------------------------------------------------------------------ | -------- |
| `sample.mp3`                         | 1.4 MB | The sample provided with the assessment (stereo, 44.1 kHz, VBR)    | 6089     |
| `espressif-mono-44100hz.mp3`         | 127 KB | MPEG-1 mono, 44.1 kHz, ID3v2.4 tag + Info frame                    | 608      |
| `espressif-stereo-44100hz.mp3`       | 254 KB | MPEG-1 stereo, 44.1 kHz, ID3v2.4 tag + Info frame                  | 608      |
| `espressif-stereo-32000hz-slice.mp3` | 42 KB  | MPEG-1 stereo, 32 kHz, 96 kbps; ID3v2.4 tag, **no** Info frame     | 99       |
| `espressif-mpeg2.5-8000hz-slice.mp3` | 20 KB  | A valid MPEG-2.5 file (8 kHz mono): out of scope, must be rejected | rejected |
| `mpeg2-slice-false-chain.bin`        | 1.2 KB | 1200 raw bytes from an MPEG-2 file; regression for false frames    | rejected |

## Where they come from, and licence

The `espressif-*` files and `mpeg2-slice-false-chain.bin` are derived from the
audio samples published by Espressif for its ESP-ADF framework
(<https://docs.espressif.com/projects/esp-adf/en/latest/design-guide/audio-samples.html>,
files at `https://dl.espressif.com/dl/audio/`), converted to MP3 by Espressif.

The music is by **Kevin MacLeod ([incompetech.com](https://incompetech.com))**:
"Galway" (the `gs-` short samples) and "Furious Freak" (the `ff-` samples),
licensed under **Creative Commons Attribution 3.0**
(<https://creativecommons.org/licenses/by/3.0/>).

Changes made here:

- `espressif-mono-44100hz.mp3`, `espressif-stereo-44100hz.mp3`: unchanged copies of `gs-16b-1c-44100hz.mp3` and `gs-16b-2c-44100hz.mp3`.
- `espressif-stereo-32000hz-slice.mp3`: the ID3 tag plus 99 audio frames cut from `ff-16b-2c-32000hz.mp3` on exact frame boundaries (the Info frame was removed, so a counter has to count every frame).
- `espressif-mpeg2.5-8000hz-slice.mp3`: the first 20,000 bytes of `ff-16b-1c-8000hz.mp3` (ends mid-frame).
- `mpeg2-slice-false-chain.bin`: bytes 296,500 to 297,700 of `ff-16b-1c-16000hz.mp3`, chosen because two chance MPEG-1-looking headers line up inside it.

`sample.mp3` is the file supplied with the assessment.

## Files that were checked but are not included

Free MP3s from other sources (for example the `ybrid/test-files` repository)
were used locally to cross-check the counter against MediaInfo, but they are
**not committed** because they carry no licence that allows redistribution.
