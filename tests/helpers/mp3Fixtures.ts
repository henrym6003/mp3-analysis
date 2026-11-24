/** Builders for tiny synthetic MP3 data shared by the tests. */

/** A silent 128kbps/44.1kHz stereo frame: valid header + zero padding to 417 bytes. */
export function frame(): Buffer {
  const buffer = Buffer.alloc(417);
  buffer.set([0xff, 0xfb, 0x90, 0x00]);
  return buffer;
}

export function xingFrame(tag: 'Xing' | 'Info'): Buffer {
  const buffer = frame();
  buffer.write(tag, 4 + 32); // stereo: after 32 bytes of side info
  return buffer;
}

export function id3v2Tag(bodySize: number): Buffer {
  const tag = Buffer.alloc(10 + bodySize);
  tag.write('ID3');
  tag[3] = 3; // version 2.3
  // syncsafe size (only valid for bodySize < 128 here)
  tag[9] = bodySize & 0x7f;
  return tag;
}

export function id3v1Tag(): Buffer {
  const tag = Buffer.alloc(128);
  tag.write('TAG');
  return tag;
}
