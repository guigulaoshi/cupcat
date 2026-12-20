// 直播提取口播用的文字识别：给几张截图的路径，每张输出一行「路径<Tab>认出来的字」（macOS 自带 Vision，中英文）。
import Vision
import AppKit
for p in CommandLine.arguments.dropFirst() {
  guard let img = NSImage(contentsOfFile: p), let cg = img.cgImage(forProposedRect: nil, context: nil, hints: nil) else { print("\(p)\t"); continue }
  let req = VNRecognizeTextRequest()
  req.recognitionLanguages = ["zh-Hans", "en-US"]
  req.recognitionLevel = .accurate
  try? VNImageRequestHandler(cgImage: cg).perform([req])
  let s = (req.results ?? []).compactMap { $0.topCandidates(1).first?.string }.joined(separator: " ")
  print("\(p)\t\(s)")
}
