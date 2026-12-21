//! Runs one static core operation on files: `formtool <op> <json> <out|-> <blob>...`.
//! A developer's tool for trying form operations on real files.
fn main() {
    let args: Vec<String> = std::env::args().collect();
    let blobs: Vec<Vec<u8>> = args[4..]
        .iter()
        .map(|p| std::fs::read(p).expect("blob"))
        .collect();
    match warraq_core::call_static(&args[1], &args[2], blobs) {
        Ok(reply) => {
            println!("{}", reply.json);
            if args[3] != "-" {
                if let Some(blob) = reply.blobs.first() {
                    std::fs::write(&args[3], blob).expect("write");
                }
            }
        }
        Err(e) => {
            eprintln!("error: {e}");
            std::process::exit(1);
        }
    }
}
