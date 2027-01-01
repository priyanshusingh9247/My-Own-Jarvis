import Foundation
import Vision
import ImageIO

let args = Array(CommandLine.arguments.dropFirst())
let boxesMode = args.contains("--boxes")
guard let imgPath = args.first(where: { $0 != "--boxes" }) else {
    exit(1)
}

let url = URL(fileURLWithPath: imgPath)
guard let src = CGImageSourceCreateWithURL(url as CFURL, nil),
      let cgImg = CGImageSourceCreateImageAtIndex(src, 0, nil) else {
    exit(1)
}

let req = VNRecognizeTextRequest()
req.recognitionLevel = .accurate
req.usesLanguageCorrection = true

let handler = VNImageRequestHandler(cgImage: cgImg, options: [:])
try? handler.perform([req])

let observations = req.results ?? []

if boxesMode {
    var items: [[String: Any]] = []
    for obs in observations {
        guard let cand = obs.topCandidates(1).first else { continue }
        let text = cand.string.trimmingCharacters(in: .whitespacesAndNewlines)
        if text.isEmpty { continue }
        let bb = obs.boundingBox
        // Convert Vision bottom-left normalized coords -> top-left normalized screen coords
        let topY = max(0.0, min(1.0, 1.0 - (bb.origin.y + bb.size.height)))
        items.append([
            "text": text,
            "x": (Double(bb.origin.x) * 10000).rounded() / 10000,
            "y": (Double(topY) * 10000).rounded() / 10000,
            "w": (Double(bb.size.width) * 10000).rounded() / 10000,
            "h": (Double(bb.size.height) * 10000).rounded() / 10000,
            "conf": (Double(cand.confidence) * 1000).rounded() / 1000
        ])
    }
    if let data = try? JSONSerialization.data(withJSONObject: items, options: []),
       let jsonStr = String(data: data, encoding: .utf8) {
        print(jsonStr)
    } else {
        print("[]")
    }
} else {
    let lines = observations.compactMap { $0.topCandidates(1).first?.string }
    print(lines.joined(separator: "\n"))
}
