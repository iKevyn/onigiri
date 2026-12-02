// swift-tools-version:5.10
import PackageDescription

let package = Package(
    name: "Onigiri",
    platforms: [.macOS("26.0")],
    targets: [
        .executableTarget(name: "Onigiri", path: "Sources/Onigiri")
    ]
)
