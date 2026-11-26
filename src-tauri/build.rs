fn main() {
    tauri_build::build();
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo:rerun-if-changed=src/dictation.m");
        cc::Build::new()
            .file("src/dictation.m")
            .flag("-fobjc-arc")
            .compile("nexo_dictation");
        println!("cargo:rustc-link-lib=framework=AVFoundation");
        println!("cargo:rustc-link-lib=framework=Foundation");
        println!("cargo:rustc-link-arg=-Wl,-weak_framework,Speech");
    }
}
