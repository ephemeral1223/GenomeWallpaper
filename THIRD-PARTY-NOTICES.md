# Components and data notices

Retain original license texts in each archive. This inventory is not a replacement for their terms. Project-owned material expressly offered under the root LICENSE uses the custom GenomeWallpaper No-Sale Source License 1.1 (LicenseRef-GenomeWallpaper-No-Sale-1.1), Copyright (c) 2026 Tomas Wade, to the extent the holder has rights. It permits modification, free redistribution and internal business use; sale of the software or modified versions needs separate permission. It is source-available, not an OSI-approved open-source license. Third-party rights below are not narrowed by that project license. Section 3A excludes Anthropic and specified related parties from all grants and bars knowingly supplying the material for their own use.

The source repository does not contain the Microsoft runtimes. Source font licenses are in apps/web/public/fonts/; copies of the Three.js and fflate notices are in licenses/. The component locations in the table describe the compiled portable package; exact versions and file hashes are recorded in its release-manifest.json and package-manifest.json.

| Shipped component | Version / origin | Terms and included location |
|---|---|---|
| Three.js | 0.180.0, npm three | MIT; assets/LICENSE-three.txt (portable: web/assets/) |
| fflate | 0.8.2, npm fflate; data-container ZIP code | MIT; assets/LICENSE-fflate.txt |
| Rajdhani | @fontsource/rajdhani 5.3.0 | SIL OFL 1.1; fonts/LICENSE-Rajdhani-OFL.txt |
| IBM Plex Mono | @fontsource/ibm-plex-mono 5.3.0 | SIL OFL 1.1; fonts/LICENSE-IBMPlexMono-OFL.txt |
| Noto Sans SC | @fontsource/noto-sans-sc (exact package recorded in manifest); shipped CJK and Latin subsets | SIL OFL 1.1; fonts/LICENSE-NotoSansSC-OFL.txt; source mapping fonts/README.md |
| Microsoft.NETCore.App / AspNetCore.App / WindowsDesktop.App | exact 10.0.x includedFrameworks in portable package-manifest.json | Original runtime license and third-party notices in portable licenses/ |
| Microsoft WebView2 SDK | 1.0.4314.35 | Original Microsoft SDK license in portable licenses/webview2-sdk/ |
| WebView2 Fixed Runtime | 156.0.4314.58 x64, pinned official Microsoft archive | Original unmodified Runtime license/credits and licenses/webview2-fixed-runtime/ |
| pBR322 | NCBI Nucleotide J01749.1 saved snapshot | samples/provenance.json records official efetch URL, retrieval time, SHA256. NCBI public sequence data, including submitter annotations; retain attribution. No project license is imposed on this data. |
| Restriction enzyme catalog | fixed-v1, 2026-10-31 | Six factual recognition motifs/cut offsets manually curated in project source, not a redistributed REBASE/Biopython database. Version and offsets retained in manifest. |
| UI graphics | AI-assisted project code, CSS/SVG/Canvas/WebGL | No downloaded icon pack or reference-video assets are redistributed. Applicable project rights follow LICENSE; this is not a claim that every generated fragment has exclusive copyright. |

Node.js, TypeScript, Vitest, Playwright, .NET SDK and NuGet test libraries are build/test tools and are not copied into the three application archives. Browser preview requires the user to have Node.js; it does not bundle it. The portable archive contains published application runtimes, not the SDK or build cache.

The owner selected the no-sale license on 2026-11-09 and authorized preparation for a public source repository and standalone preview download. The preview retains the accepted share-20261107-08 program bytes and scoped local verification. Wallpaper Engine, clean-machine, multi-monitor/DPI and lifecycle coverage are not established by publishing source or a preview. Historical all-platform G7 acceptance is not claimed.
