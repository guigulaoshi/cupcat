// 把一张图里能抠出来的东西（桌子、石头……）一个一个存成黑白遮罩：用苹果系统自带的“抠出主体”（Vision 的 VNGenerateForegroundInstanceMaskRequest），本机算、不联网。
// 用法：swift subjects.swift <图片> <输出目录>   → 输出目录里 subject-1.png、subject-2.png……（白的是这个东西，和原图一样大）、all.png（全部主体）
import Foundation
import Vision
import CoreImage
import ImageIO
import UniformTypeIdentifiers

let args = CommandLine.arguments
guard args.count == 3 else { print("用法：swift subjects.swift <图片> <输出目录>"); exit(2) }
let input = URL(fileURLWithPath: args[1]), out = URL(fileURLWithPath: args[2])
try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
guard let src = CGImageSourceCreateWithURL(input as CFURL, nil), let image = CGImageSourceCreateImageAtIndex(src, 0, nil) else { print("读不了图"); exit(1) }
let handler = VNImageRequestHandler(cgImage: image)
let request = VNGenerateForegroundInstanceMaskRequest()
try handler.perform([request])
guard let result = request.results?.first else { print("没找到主体"); exit(0) }
let context = CIContext()
func save(_ buffer: CVPixelBuffer, _ name: String) throws {
  let ci = CIImage(cvPixelBuffer: buffer)
  guard let cg = context.createCGImage(ci, from: ci.extent) else { return }
  let url = out.appendingPathComponent(name)
  guard let dest = CGImageDestinationCreateWithURL(url as CFURL, UTType.png.identifier as CFString, 1, nil) else { return }
  CGImageDestinationAddImage(dest, cg, nil); CGImageDestinationFinalize(dest)
}
for i in result.allInstances {
  let mask = try result.generateScaledMaskForImage(forInstances: [i], from: handler)
  try save(mask, "subject-\(i).png")
}
try save(try result.generateScaledMaskForImage(forInstances: result.allInstances, from: handler), "all.png")
print("找到 \(result.allInstances.count) 个主体")
