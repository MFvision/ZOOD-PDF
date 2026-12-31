import CoreGraphics
import UIKit

/// A picture as a one-page PDF, the way a photo opened from Files or
/// "Open in" is shown before the scanner has read it: the picture fitted
/// on A4 (turned to the picture's way) and centred, as the core's
/// `create.images` places it — drawn by UIKit here because a document is
/// read synchronously, before the core is asked anything.
enum PicturePDF {
    static func make(from image: CGImage) -> Data? {
        make(from: [image])
    }

    /// Several, a page to each: the pages of a TIFF.
    static func make(from images: [CGImage]) -> Data? {
        let images = images.filter { $0.width > 0 && $0.height > 0 }
        guard !images.isEmpty else { return nil }
        let renderer = UIGraphicsPDFRenderer(bounds: CGRect(x: 0, y: 0, width: 595, height: 842))
        let data = renderer.pdfData { context in
            for image in images {
                let pixels = CGSize(width: image.width, height: image.height)
                let placement = ScanExporter.placement(of: pixels)
                context.beginPage(withBounds: CGRect(origin: .zero, size: placement.paper), pageInfo: [:])
                let rect = CGRect(x: placement.offset.x, y: placement.offset.y,
                                  width: pixels.width * placement.scale, height: pixels.height * placement.scale)
                UIImage(cgImage: image).draw(in: rect)
            }
        }
        return data.isEmpty ? nil : data
    }
}
