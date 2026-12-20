// 抠像对比用：拿苹果系统自带的人像分割（Vision 的 VNGeneratePersonSegmentationRequest，OBS 里 obs-mac-backgroundremoval 插件用的就是它）
// 把一个文件夹里的每一帧算一张遮罩（白是人、黑是背景，和原图一样大），存到输出文件夹，并打印每帧平均用时。
// 用法：swift apple-matte.swift <帧文件夹> <输出文件夹> <accurate|balanced|fast>
import Foundation
import Vision
import CoreImage
import ImageIO
import UniformTypeIdentifiers

let a = CommandLine.arguments
guard a.count == 4 else { print("用法：swift apple-matte.swift <帧文件夹> <输出文件夹> <accurate|balanced|fast>"); exit(2) }
let inDir = URL(fileURLWithPath: a[1]), outDir = URL(fileURLWithPath: a[2])
try? FileManager.default.createDirectory(at: outDir, withIntermediateDirectories: true)
let request = VNGeneratePersonSegmentationRequest()
request.qualityLevel = ["accurate": .accurate, "fast": .fast][a[3]] ?? .balanced
request.outputPixelFormat = kCVPixelFormatType_OneComponent8
let ctx = CIContext()
let names = (try FileManager.default.contentsOfDirectory(atPath: inDir.path)).filter { $0.hasSuffix(".png") }.sorted()
var total = 0.0
for n in names {
  guard let src = CGImageSourceCreateWithURL(inDir.appendingPathComponent(n) as CFURL, nil), let img = CGImageSourceCreateImageAtIndex(src, 0, nil) else { continue }
  let t = Date()
  try VNImageRequestHandler(cgImage: img).perform([request])
  total += Date().timeIntervalSince(t)
  guard let buf = request.results?.first?.pixelBuffer else { continue }
  var mask = CIImage(cvPixelBuffer: buf)
  mask = mask.transformed(by: CGAffineTransform(scaleX: CGFloat(img.width) / mask.extent.width, y: CGFloat(img.height) / mask.extent.height))
  guard let cg = ctx.createCGImage(mask, from: CGRect(x: 0, y: 0, width: img.width, height: img.height), format: .L8, colorSpace: CGColorSpaceCreateDeviceGray()),
        let dest = CGImageDestinationCreateWithURL(outDir.appendingPathComponent(n) as CFURL, UTType.png.identifier as CFString, 1, nil) else { continue }
  CGImageDestinationAddImage(dest, cg, nil); CGImageDestinationFinalize(dest)
}
print(String(format: "%@：%d 帧，每帧平均 %.1f 毫秒", a[3], names.count, total / Double(max(1, names.count)) * 1000))
