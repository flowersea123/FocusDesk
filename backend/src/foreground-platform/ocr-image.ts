/** Read bounded JPEG dimensions before invoking a decoder, without allocating a bitmap. */
export function ocrJpeg(image: unknown): {bytes:Buffer; width:number; height:number} | undefined {
  if (typeof image !== 'string' || image.length > 1_398_140 || !image.startsWith('data:image/jpeg;base64,/9j/')) return;
  const encoded=image.slice('data:image/jpeg;base64,'.length),bytes=Buffer.from(encoded,'base64');
  if (bytes.length<12 || bytes.length>1_048_576 || bytes.toString('base64')!==encoded ||
      bytes.readUInt16BE(0)!==0xffd8 || bytes.readUInt16BE(bytes.length-2)!==0xffd9) return;
  let offset=2;
  while (offset+4<=bytes.length) {
    if (bytes[offset++]!==0xff) return;
    while (bytes[offset]===0xff) offset++;
    const marker=bytes[offset++];
    if (marker===0xda || marker===0xd9) return;
    const length=bytes.readUInt16BE(offset);
    if (length<2 || offset+length>bytes.length) return;
    if ([0xc0,0xc1,0xc2].includes(marker)) {
      if (length<8) return;
      const height=bytes.readUInt16BE(offset+3),width=bytes.readUInt16BE(offset+5);
      if (width<1||height<1||width>1440||height>1440) return;
      return {bytes,width,height};
    }
    offset+=length;
  }
}
