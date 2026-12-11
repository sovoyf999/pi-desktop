# Third-party components

Pi Desktop's original code is MIT-licensed (see [LICENSE](LICENSE)). The app bundles or builds on
the following third-party components. Their licenses apply to those components, not to the original
Pi Desktop code.

## Runtime (included in the release APK, not committed to this repository)

| Component | License | Upstream |
| --- | --- | --- |
| Pi coding agent | MIT | https://pi.dev · https://github.com/earendil-works/pi |
| Node.js | MIT | https://nodejs.org |
| GNU bash | GPL-3.0-or-later | https://www.gnu.org/software/bash/ |
| git | GPL-2.0 | https://git-scm.com |
| curl | MIT-like (curl license) | https://curl.se |
| jq | MIT | https://jqlang.github.io/jq/ |
| ripgrep | MIT / Unlicense | https://github.com/BurntSushi/ripgrep |
| fd | MIT / Apache-2.0 | https://github.com/sharkdp/fd |
| Termux packages and their dependencies | respective upstream licenses | https://termux.dev |

The runtime is assembled from the local Termux/cccodroid toolchain by
`stage-runtime.py`; it is not vendored in this repository. See the upstream projects for full
license texts.

## Web UI assets (included in `assets/`)

| Component | License | Files |
| --- | --- | --- |
| xterm.js | MIT | `assets/xterm.js`, `assets/xterm.css` |
| marked | MIT | `assets/marked.js`; see `assets/licenses/marked-LICENSE` |
| DOMPurify | Apache-2.0 OR MPL-2.0 | `assets/purify.js`; see `assets/licenses/dompurify-LICENSE` |
| Inter, Source Han-derived CJK and Spectral fonts | SIL Open Font License 1.1 | `assets/fonts/`; see `OFL-CC-Text.txt` and `OFL-CCMono.txt` |

## Android system components

The build uses the device's `framework.jar` / `framework-res.apk` only to compile and link against
the Android platform. They are not redistributed in this repository or the APK under this project's
license; Android is a trademark of Google LLC.