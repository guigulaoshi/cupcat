// 截图识字（macOS Vision，中英文）。
// 用法：swiftc -O ocr.swift -o ocr 编一次；ocr <图>... 每张图打一行 JSON：{file, lines:[{text, confidence, x, y, w, h}]}，坐标是 0–1、左下角为原点
import Foundation
import Vision
import ImageIO
for path in CommandLine.arguments.dropFirst() {
 do {
  let req = VNRecognizeTextRequest()
  req.recognitionLevel = .accurate
  req.recognitionLanguages = ["zh-Hans", "en-US"]
  req.usesLanguageCorrection = true
  let handler = VNImageRequestHandler(url: URL(fileURLWithPath:path), options: [:])
  try handler.perform([req])
  let lines = (req.results ?? []).compactMap { r -> [String:Any]? in
    guard let c = r.topCandidates(1).first else {return nil}
    return ["text":c.string,"confidence":c.confidence,"x":r.boundingBox.minX,"y":r.boundingBox.minY,"w":r.boundingBox.width,"h":r.boundingBox.height]
  }
  let obj:[String:Any] = ["file":path,"lines":lines]
  let data = try JSONSerialization.data(withJSONObject:obj, options:[.sortedKeys])
  print(String(data:data,encoding:.utf8)!)
 } catch {fputs("OCR error: \(error)\n",stderr)}
}
