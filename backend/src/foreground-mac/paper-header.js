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
  const results = request.results, boxes = [];
  for (let i = 0; i < results.count; ++i) {
    const hit = results.objectAtIndex(i), candidate = hit.topCandidates(1).firstObject;
    if (!candidate || Number(candidate.confidence) < (crop ? 0.32 : windowText ? 0.55 : 0.35)) continue;
    const b = hit.boundingBox;
    boxes.push({text:ObjC.unwrap(candidate.string).slice(0, 240), x:b.origin.x * width, width:b.size.width * width,
      y:(1 - b.origin.y - b.size.height / 2) * height * fraction, height:b.size.height * height * fraction});
  }
  return JSON.stringify(windowText ? {width, height, boxes:boxes.slice(0, 100)} : boxes);
}
