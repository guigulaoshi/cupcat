// 黑客帝国人物边缘的字表（边缘的乱码要和背景数字雨是同一批字，不能单调地只有几个数字）：
// 把背景数字雨用的那批字（wall.js 的 BASE：半角片假名、数字、几个符号；再加默认的几个汉字），用和背景一样的冬青黑体，画成一张透明底白字的格子图，
// OBS 里人物边缘的着色器（obs/matrix-code-edge.shader）从这张图里取字，边缘上的乱码就和背景落的字是一套。
//   swift mac/Glyphs.swift <输出的 png> [汉字]      会打印一行 JSON：{"cols":16,"rows":6,"base":69,"han":16}
// 汉字是主播资料（config/profile.json）里的 glyphs，服务启动时传进来；不传就用下面的默认几个。
// 字的顺序：先 BASE 那些（base 个），再汉字（han 个）；一格 64×64 像素，字在格子中间、大约 48 像素高。图放本机运行目录，不进 Git。
import AppKit

let BASE = Array("ｦｧｨｩｪｫｬｭｮｯｰｱｲｳｴｵｶｷｸｹｺｻｼｽｾｿﾀﾁﾂﾃﾄﾅﾆﾇﾈﾉﾊﾋﾌﾍﾎﾏﾐﾑﾒﾓﾔﾕﾖﾗﾘﾙﾚﾛﾜﾝ0123456789:.=*+-<>¦|")
let HAN = Array(CommandLine.arguments.count >= 3 && !CommandLine.arguments[2].isEmpty ? CommandLine.arguments[2] : "直播观众弹幕")
let all = BASE + HAN
let cols = 16, cell = 64, rows = (all.count + cols - 1) / cols
guard CommandLine.arguments.count >= 2 else { FileHandle.standardError.write("用法：swift Glyphs.swift <输出的 png> [汉字]\n".data(using: .utf8)!); exit(1) }

let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: cols * cell, pixelsHigh: rows * cell, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
NSGraphicsContext.saveGraphicsState()
NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
NSColor.clear.set(); NSRect(x: 0, y: 0, width: cols * cell, height: rows * cell).fill()
let font = NSFont(name: "HiraginoSans-W6", size: 46) ?? NSFont(name: "PingFangSC-Semibold", size: 46) ?? NSFont.monospacedSystemFont(ofSize: 46, weight: .semibold)
let style = NSMutableParagraphStyle(); style.alignment = .center
let attrs: [NSAttributedString.Key: Any] = [.font: font, .foregroundColor: NSColor.white, .paragraphStyle: style]
for (i, ch) in all.enumerated() {
  let col = i % cols, row = i / cols
  let text = NSAttributedString(string: String(ch), attributes: attrs)
  let size = text.size()
  // 图的坐标原点在左下角：第 0 行画在最上面
  let x = CGFloat(col * cell), y = CGFloat((rows - 1 - row) * cell) + (CGFloat(cell) - size.height) / 2
  text.draw(in: NSRect(x: x, y: y, width: CGFloat(cell), height: size.height))
}
NSGraphicsContext.restoreGraphicsState()
try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: CommandLine.arguments[1]))
print("{\"cols\":\(cols),\"rows\":\(rows),\"base\":\(BASE.count),\"han\":\(HAN.count)}")
