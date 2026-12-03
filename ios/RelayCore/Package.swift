// swift-tools-version:5.9
import PackageDescription

// Platform-independent relay pairing core. The iOS app compiles these same files directly (see README.md);
// Apple platforms use CryptoKit, Linux (the Docker test run) uses swift-crypto, which has the same API.
let package = Package(
    name: "RelayCore",
    platforms: [.macOS(.v13), .iOS(.v16)],
    products: [.library(name: "RelayCore", targets: ["RelayCore"])],
    dependencies: [
        .package(url: "https://github.com/apple/swift-crypto.git", exact: "3.10.0"),
    ],
    targets: [
        .target(name: "RelayCore", dependencies: [
            .product(name: "Crypto", package: "swift-crypto", condition: .when(platforms: [.linux])),
        ]),
        .testTarget(name: "RelayCoreTests", dependencies: [
            "RelayCore",
            .product(name: "Crypto", package: "swift-crypto", condition: .when(platforms: [.linux])),
        ], exclude: ["vectors.json"]),
    ]
)
