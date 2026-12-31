/// Words as they come out of a page, fit for a file of text.
enum PlainText {
    /// Without control characters: a broken font table maps letters to
    /// U+0000, which stands for nothing and stops some programs reading.
    static func clean(_ text: String) -> String {
        String(text.unicodeScalars.filter { scalar in
            switch scalar.value {
            case 0x9, 0xA, 0xD: true
            case 0x0...0x1F, 0x7F, 0xFFFE, 0xFFFF: false
            default: true
            }
        }.map(Character.init))
    }
}
