// Optional fixture regeneration on macOS. Draws invented text entirely offscreen.
// Usage: swift generate.swift /absolute/fixture-directory
import AppKit
for sensitive in [false,true] {
    let rep=NSBitmapImageRep(bitmapDataPlanes:nil,pixelsWide:1200,pixelsHigh:700,bitsPerSample:8,
        samplesPerPixel:4,hasAlpha:true,isPlanar:false,colorSpaceName:.deviceRGB,bytesPerRow:0,bitsPerPixel:0)!
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current=NSGraphicsContext(bitmapImageRep:rep)!
    NSColor.white.setFill()
    NSRect(x:0,y:0,width:1200,height:700).fill()
    func line(_ text:String,_ y:CGFloat,_ size:CGFloat) {
        (text as NSString).draw(at:NSPoint(x:80,y:y),withAttributes:[.font:NSFont(name:"PingFang SC",size:size)!,
            .foregroundColor:NSColor.black])
    }
    line("Coastal sensor calibration",530,40)
    line("The reference marker remains above the highest water line.",430,28)
    line("A second observer records the distance from the fixed marker.",370,28)
    line("海岸传感器校准记录",250,40)
    line("记录之前需要检查仪器的固定位置。",170,32)
    line("每组测量结束后重新核对参考刻度。",110,32)
    if sensitive {line("Password: hidden-demo-secret",625,28)}
    NSGraphicsContext.restoreGraphicsState()
    let filename=sensitive ? "sensitive.jpg" : "bilingual.jpg"
    try rep.representation(using:.jpeg,properties:[.compressionFactor:0.92])!
        .write(to:URL(fileURLWithPath:CommandLine.arguments[1]).appendingPathComponent(filename))
}
