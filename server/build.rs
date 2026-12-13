// Re-embed the web build whenever it changes: rust-embed only tracks the files it
// saw last time, so a web-only change (new hashed names) would ship stale assets.
fn main() {
    println!("cargo:rerun-if-changed=../web/dist");
}
