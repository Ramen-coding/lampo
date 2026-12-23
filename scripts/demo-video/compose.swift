// Mette il film dell'app dentro le scene: compose film.mov marks.json touches.json cartellaScene uscita.mp4 uscita.gif
import AVFoundation; import AppKit
let a = CommandLine.arguments, W = 1600, H = 1000, fps = 30.0
struct Mark: Decodable { let name: String; let t: Double }
let marks = try! JSONDecoder().decode([Mark].self, from: Data(contentsOf: URL(fileURLWithPath: a[2])))
let touches = try! JSONDecoder().decode([String: [Double]].self, from: Data(contentsOf: URL(fileURLWithPath: a[3])))
let end = marks.last!.t, scenes = marks.filter { $0.name.hasPrefix("scene") }
let layers = scenes.indices.map { i -> CGImage in NSBitmapImageRep(data: try! Data(contentsOf: URL(fileURLWithPath: "\(a[4])/s\(i).png")))!.cgImage! }
let rgb = CGColorSpace(name: CGColorSpace.sRGB)!, info = CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue
// film: fotogrammi a cadenza variabile, vale l'ultimo già uscito
let asset = AVURLAsset(url: URL(fileURLWithPath: a[1])), track = asset.tracks(withMediaType: .video)[0], reader = try! AVAssetReader(asset: asset)
let output = AVAssetReaderTrackOutput(track: track, outputSettings: [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA]); reader.add(output); reader.startReading()
var shown: CGImage?, next: (Double, CGImage)?
func pull() -> (Double, CGImage)? { guard let s = output.copyNextSampleBuffer(), let p = CMSampleBufferGetImageBuffer(s) else { return nil }
  CVPixelBufferLockBaseAddress(p, .readOnly); defer { CVPixelBufferUnlockBaseAddress(p, .readOnly) }
  let c = CGContext(data: CVPixelBufferGetBaseAddress(p), width: CVPixelBufferGetWidth(p), height: CVPixelBufferGetHeight(p), bitsPerComponent: 8, bytesPerRow: CVPixelBufferGetBytesPerRow(p), space: rgb, bitmapInfo: info)!
  return (CMTimeGetSeconds(CMSampleBufferGetPresentationTimeStamp(s)), c.makeImage()!) }
next = pull(); let shift = next?.0 ?? 0
func film(_ t: Double) -> CGImage { while let n = next, n.0 - shift <= t || shown == nil { shown = n.1; next = pull() }; return shown! }
// video
let mp4 = URL(fileURLWithPath: a[5]); try? FileManager.default.removeItem(at: mp4); let writer = try! AVAssetWriter(outputURL: mp4, fileType: .mp4); writer.shouldOptimizeForNetworkUse = true
let input = AVAssetWriterInput(mediaType: .video, outputSettings: [AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: W, AVVideoHeightKey: H, AVVideoCompressionPropertiesKey: [AVVideoAverageBitRateKey: 1_600_000, AVVideoProfileLevelKey: AVVideoProfileLevelH264HighAutoLevel, AVVideoMaxKeyFrameIntervalKey: 120]])
let adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input, sourcePixelBufferAttributes: [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA, kCVPixelBufferWidthKey as String: W, kCVPixelBufferHeightKey as String: H])
writer.add(input); writer.startWriting(); writer.startSession(atSourceTime: .zero)
let screen = CGRect(x: 1088, y: 64, width: 401, height: 872)
func draw(_ c: CGContext, _ t: Double) {
  c.interpolationQuality = .high; let full = CGRect(x: 0, y: 0, width: W, height: H), i = scenes.lastIndex { $0.t <= t } ?? 0
  c.draw(layers[i], in: full); let mix = (t - scenes[i].t) / 0.35
  if i > 0, mix < 1 { c.saveGState(); c.setAlpha(1 - mix); c.draw(layers[i-1], in: full); c.restoreGState() }
  c.saveGState(); c.translateBy(x: 0, y: CGFloat(H)); c.scaleBy(x: 1, y: -1)
  c.addPath(CGPath(roundedRect: screen, cornerWidth: 62, cornerHeight: 62, transform: nil)); c.clip()
  c.saveGState(); c.translateBy(x: screen.minX, y: screen.maxY); c.scaleBy(x: 1, y: -1); c.draw(film(t), in: CGRect(x: 0, y: 0, width: screen.width, height: screen.height)); c.restoreGState()
  c.setFillColor(.black); c.addPath(CGPath(roundedRect: CGRect(x: screen.midX - 61, y: screen.minY + 14, width: 122, height: 36), cornerWidth: 18, cornerHeight: 18, transform: nil)); c.fillPath()
  for m in marks { guard let p = touches[m.name] else { continue }; let d = t - m.t; if d < -0.18 || d > 0.42 { continue }
    let grow = min(1, max(0, (d + 0.18) / 0.18)), fade = d < 0.12 ? 1 : 1 - (d - 0.12) / 0.3, r = 34 - 10 * grow
    let q = CGRect(x: screen.minX + p[0] * screen.width - r, y: screen.minY + p[1] * screen.height - r, width: 2*r, height: 2*r)
    c.setFillColor(CGColor(srgbRed: 1, green: 1, blue: 1, alpha: 0.42 * grow * fade)); c.fillEllipse(in: q); c.setStrokeColor(CGColor(srgbRed: 1, green: 1, blue: 1, alpha: 0.8 * grow * fade)); c.setLineWidth(2.5); c.strokeEllipse(in: q) }
  c.restoreGState() }
let gw = 800, gh = 500; var small: [[UInt32]] = []; let gifEvery = 3 // 10 fotogrammi al secondo
let n = Int(end * fps)
for k in 0..<n { autoreleasepool {
  while !input.isReadyForMoreMediaData { usleep(2000) }
  var pb: CVPixelBuffer?; CVPixelBufferPoolCreatePixelBuffer(nil, adaptor.pixelBufferPool!, &pb); CVPixelBufferLockBaseAddress(pb!, [])
  let c = CGContext(data: CVPixelBufferGetBaseAddress(pb!), width: W, height: H, bitsPerComponent: 8, bytesPerRow: CVPixelBufferGetBytesPerRow(pb!), space: rgb, bitmapInfo: info)!
  draw(c, Double(k) / fps)
  if k % gifEvery == 0 { var b = [UInt32](repeating: 0, count: gw*gh); let s = CGContext(data: &b, width: gw, height: gh, bitsPerComponent: 8, bytesPerRow: gw*4, space: rgb, bitmapInfo: info)!; s.interpolationQuality = .high; s.draw(c.makeImage()!, in: CGRect(x: 0, y: 0, width: gw, height: gh)); small.append(b) }
  CVPixelBufferUnlockBaseAddress(pb!, []); adaptor.append(pb!, withPresentationTime: CMTime(value: CMTimeValue(k), timescale: CMTimeScale(fps))) } }
input.markAsFinished(); let sem = DispatchSemaphore(value: 0); writer.finishWriting { sem.signal() }; sem.wait()
// GIF: tavolozza unica (taglio mediano), solo i pixel che cambiano
func key(_ p: UInt32) -> Int { Int((p >> 19) & 31) << 10 | Int((p >> 11) & 31) << 5 | Int((p >> 3) & 31) }
var count = [Int](repeating: 0, count: 32768), sum = [[Int]](repeating: [0,0,0], count: 32768)
for f in stride(from: 0, to: small.count, by: 6) { for p in small[f] { let q = key(p); count[q] += 1; sum[q][0] += Int((p>>16)&255); sum[q][1] += Int((p>>8)&255); sum[q][2] += Int(p&255) } }
var boxes = [(0..<32768).filter { count[$0] > 0 }]
func ch(_ k: Int, _ c: Int) -> Int { (k >> (10 - 5*c)) & 31 }
func spread(_ b: [Int]) -> (Int, Int) { var best = (0, -1); for c in 0..<3 { let v = b.map { ch($0, c) }; let r = v.max()! - v.min()!; if r > best.1 { best = (c, r) } }; return best }
func weight(_ b: [Int]) -> Double { let s = spread(b).1; return s == 0 ? 0 : Double(s) * pow(Double(b.reduce(0) { $0 + count[$1] }), 0.35) }
var weights = boxes.map(weight)
while boxes.count < 255 { let i = weights.indices.max { weights[$0] < weights[$1] }!; if weights[i] == 0 { break }
  let c = spread(boxes[i]).0, b = boxes[i].sorted { ch($0, c) < ch($1, c) }, half = b.reduce(0) { $0 + count[$1] } / 2; var acc = 0, cut = 0; while cut < b.count - 1 { acc += count[b[cut]]; cut += 1; if acc >= half { break } }
  boxes[i] = Array(b[..<cut]); boxes.append(Array(b[cut...])); weights[i] = weight(boxes[i]); weights.append(weight(boxes.last!)) }
var pal = boxes.map { b -> [Int] in let t = max(1, b.reduce(0) { $0 + count[$1] }); return (0..<3).map { c in b.reduce(0) { $0 + sum[$1][c] } / t } }
let near = (0..<32768).map { k -> UInt8 in var best = Int.max, r = 0; for (i, p) in pal.enumerated() { let d0 = p[0] - (ch(k,0)*8+4), d1 = p[1] - (ch(k,1)*8+4), d2 = p[2] - (ch(k,2)*8+4), d = 3*d0*d0 + 6*d1*d1 + d2*d2; if d < best { best = d; r = i } }; return UInt8(r) }
while pal.count < 256 { pal.append([0,0,0]) }
var g = Data("GIF89a".utf8); func u16(_ v: Int) { g.append(UInt8(v & 255)); g.append(UInt8(v >> 8)) }
u16(gw); u16(gh); g.append(contentsOf: [0xF7, 0, 0]); for p in pal { g.append(contentsOf: p.map { UInt8($0) }) }
g.append(contentsOf: [0x21, 0xFF, 11]); g.append(Data("NETSCAPE2.0".utf8)); g.append(contentsOf: [3, 1, 0, 0, 0])
var table = [Int32](repeating: 0, count: 4096*256), gen: Int32 = 0
func lzw(_ px: [UInt8]) -> [UInt8] { var out: [UInt8] = [], acc = 0, bits = 0, size = 9, nextCode = 258
  func put(_ c: Int) { acc |= c << bits; bits += size; while bits >= 8 { out.append(UInt8(acc & 255)); acc >>= 8; bits -= 8 } }
  gen += 1; put(256); var cur = Int(px[0])
  for v in px.dropFirst() { let s = cur * 256 + Int(v), e = table[s]; if e >> 12 == gen { cur = Int(e & 4095); continue }
    put(cur); if nextCode < 4096 { table[s] = gen << 12 | Int32(nextCode); nextCode += 1; if nextCode - 1 == 1 << size && size < 12 { size += 1 } } else { put(256); gen += 1; size = 9; nextCode = 258 }; cur = Int(v) }
  put(cur); put(257); if bits > 0 { out.append(UInt8(acc & 255)) }; return out }
var canvas = [UInt8](repeating: 255, count: gw*gh), pending: (Int, Int, Int, Int, [UInt8])?, hold = 0
func flush() { guard let (x, y, w, h, px) = pending else { return }
  g.append(contentsOf: [0x21, 0xF9, 4, 0b00000101]); u16(hold * 10); g.append(contentsOf: [255, 0, 0x2C]); u16(x); u16(y); u16(w); u16(h); g.append(contentsOf: [0, 8])
  let d = lzw(px); var i = 0; while i < d.count { let m = min(255, d.count - i); g.append(UInt8(m)); g.append(contentsOf: d[i..<i+m]); i += m }; g.append(0) }
for f in small { let ix = f.map { near[key($0)] }; var x0 = gw, x1 = -1, y0 = gh, y1 = -1
  for y in 0..<gh { for x in 0..<gw where ix[y*gw+x] != canvas[y*gw+x] { x0 = min(x0,x); x1 = max(x1,x); y0 = min(y0,y); y1 = max(y1,y) } }
  if x1 < 0 { hold += 1; continue }; flush(); hold = 1; var px: [UInt8] = []; px.reserveCapacity((x1-x0+1)*(y1-y0+1))
  for y in y0...y1 { for x in x0...x1 { let i = y*gw+x; px.append(ix[i] == canvas[i] ? 255 : ix[i]); canvas[i] = ix[i] } }
  pending = (x0, y0, x1-x0+1, y1-y0+1, px) }
flush(); g.append(0x3B); try! g.write(to: URL(fileURLWithPath: a[6]))
print(String(format: "%.1f s, mp4 %.1f MB, gif %.1f MB, colori %d", end, Double(try! Data(contentsOf: mp4).count)/1e6, Double(g.count)/1e6, boxes.count))
