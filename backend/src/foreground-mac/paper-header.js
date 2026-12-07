// Runs under macOS JavaScript for Automation. Input is only the recorder's existing JPEG.
// Return bounded header or document-window OCR over stdout. This helper writes no files.
ObjC.import('Foundation');
ObjC.import('AppKit');
ObjC.import('Vision');
function run(argv) {
  const data = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
  const frame = $.NSBitmapImageRep.imageRepWithData(data);
  if (!frame || !frame.pixelsHigh || !frame.pixelsWide) return '[]';
  const width = Number(frame.pixelsWide), height = Number(frame.pixelsHigh);
  const request = $.VNRecognizeTextRequest.alloc.init;
  request.recognitionLevel = 0;
  request.usesLanguageCorrection = false;
  const crop = argv[0] === 'visible-crop';
  request.recognitionLanguages = crop ? ['zh-Hans', 'en-US', 'zh-Hant'] : ['en-US', 'zh-Hans', 'zh-Hant'];
  const windowText = crop || argv[0] === 'window';
  // A fixed first language can drop English viewer controls or the Chinese article itself.
  if (windowText) request.automaticallyDetectsLanguage = true;
  const fraction = windowText ? 1 : Math.min(1, 260 / height);
  request.regionOfInterest = $.CGRectMake(0, 1 - fraction, 1, fraction);
  const handler = $.VNImageRequestHandler.alloc.initWithCGImageOptions(frame.CGImage, $({}));
  const error = Ref();
  if (!handler.performRequestsError($.NSArray.arrayWithObject(request), error)) throw Error('OCR unavailable');
  const results = request.results, boxes = [], motherRows = [];
  for (let i = 0; i < results.count; ++i) {
    const hit = results.objectAtIndex(i), candidate = hit.topCandidates(1).firstObject;
    if (!candidate) continue;
    const b = hit.boundingBox;
    if (crop && Number(candidate.confidence)>=.10) motherRows.push({text:ObjC.unwrap(candidate.string),
      x:b.origin.x*width,width:b.size.width*width,y:(1-b.origin.y-b.size.height/2)*height,height:b.size.height*height});
    if (Number(candidate.confidence) < (crop ? 0.32 : windowText ? 0.55 : 0.35)) continue;
    boxes.push({text:ObjC.unwrap(candidate.string).slice(0, 240), x:b.origin.x * width, width:b.size.width * width,
      y:(1 - b.origin.y - b.size.height / 2) * height * fraction, height:b.size.height * height * fraction});
  }
  // A back glyph can merge into the provider heading and a toolbar icon into
  // the address. One bounded UI-only read can corroborate controls independently;
  // none of these bytes may become observed body text.
  if (crop && boxes.some(row=>row.y>height*.08 && row.y<height*.20 && /^[<‹〈←く]\s*[A-Za-z\u3400-\u9fff]/.test(row.text))) {
    const roi={x:.30,y:.80,width:.70,height:.20};
    request.regionOfInterest=$.CGRectMake(roi.x,roi.y,roi.width,roi.height);
    if (handler.performRequestsError($.NSArray.arrayWithObject(request),Ref())) {
      const hits=request.results;
      for (let j=0;j<hits.count && j<12;++j) {
        const hit=hits.objectAtIndex(j),candidate=hit.topCandidates(1).firstObject;
        if (!candidate || Number(candidate.confidence)<.32) continue;
        const r=hit.boundingBox;
        boxes.push({text:ObjC.unwrap(candidate.string).slice(0,240),interfaceOnly:true,
          x:(roi.x+r.origin.x*roi.width)*width,width:r.size.width*roi.width*width,
          y:(1-roi.y-roi.height+(1-r.origin.y-r.size.height/2)*roi.height)*height,height:r.size.height*roi.height*height});
      }
    }
  }
  // A mixed formula can lower confidence for an otherwise readable Chinese line.
  // Sparse visible crops get at most two overlapping, visible-only interior reads.
  // Retain only literal prefixes agreed by both regions; never complete a formula.
  if (crop && boxes.filter(row=>!row.interfaceOnly).length < 16) {
    function prefixes(roi) {
      request.regionOfInterest = $.CGRectMake(roi.x, roi.y, roi.width, roi.height);
      if (!handler.performRequestsError($.NSArray.arrayWithObject(request), Ref())) return [];
      const hits = request.results, found = [];
      for (let j = 0; j < hits.count && found.length < 24; ++j) {
        const hit = hits.objectAtIndex(j), word = hit.topCandidates(1).firstObject;
        if (!word || Number(word.confidence) < .30) continue;
        const line = ObjC.unwrap(word.string);
        if (/[.\-]\s*(?:pdf|docx?|pptx?|xlsx?|png|jpe?g|webp|txt)\b/i.test(line)) continue;
        const match = /^[\s\d.,，。:：、;；()（）【】\u3400-\u9fff]+/.exec(line);
        if (!match || (match[0].match(/[\u3400-\u9fff]/g) || []).length < 6) continue;
        const prefix = match[0].replace(/^[\s.,，。:：、;；]+|[\s.,，。:：、;；]+$/g, '');
        const start = line.indexOf(prefix), rectangle = word.boundingBoxForRangeError($.NSMakeRange(start, prefix.length), Ref());
        if (!rectangle) continue;
        const r = rectangle.boundingBox;
        found.push({text:prefix,parentText:line, x:(roi.x + r.origin.x * roi.width) * width,
          width:r.size.width * roi.width * width,
          y:(1 - roi.y - roi.height + (1 - r.origin.y - r.size.height / 2) * roi.height) * height,
          height:r.size.height * roi.height * height});
      }
      return found;
    }
    const first = prefixes({x:.10,y:.15,width:.66,height:.67});
    const second = prefixes({x:.12,y:.15,width:.62,height:.67});
    for (const a of first) {
      const b = second.find(row => Math.abs(row.y-a.y) < Math.max(row.height,a.height) * .55 &&
        row.text === a.text);
      if (!b || boxes.some(row => row.text === a.text) || motherRows.some(row=>
        /[.\-]\s*(?:pdf|docx?|pptx?|xlsx?|png|jpe?g|webp|txt)\b/i.test(row.text) &&
        Math.abs(row.y-a.y)<Math.max(row.height,a.height)*.65 &&
        Math.min(row.x+row.width,a.x+a.width)>Math.max(row.x,a.x))) continue;
      boxes.push({...a,interior:true});
    }
  }
  return JSON.stringify(windowText ? {width, height, boxes:boxes.slice(0, 100)} : boxes);
}
