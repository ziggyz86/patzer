# Third-party notices

Patzer is MIT-licensed (see [LICENSE](LICENSE)), but bundles third-party code under several licenses. The list below covers the runtime dependencies whose licenses meaningfully affect redistributors.

## chessground (GPL-3.0)

> https://github.com/lichess-org/chessground

The web frontend imports [`chessground`](https://github.com/lichess-org/chessground), which is **licensed under GPL-3.0**. If you redistribute a built/compiled artifact that includes chessground, the combined work must comply with GPL-3.0 — that is more restrictive than MIT. In practice for Patzer:

- **Source distribution** (this git repo, `npm install` from sources): you're fine — chessground is a runtime dependency under its own license.
- **Binary distribution** (the built Docker image we publish, or any fork that ships compiled bundles): the combined image is effectively GPL-3.0, and you must be ready to provide source on request and not impose additional restrictions.

If GPL is a problem for you, you would need to swap chessground for an MIT-compatible board (e.g. roll your own SVG board renderer). Patzer doesn't have a non-GPL fallback yet.

## Stockfish (GPL-3.0)

The container image apt-installs the upstream Stockfish package, which is GPL-3.0. We invoke it as a separate process over UCI; we do not link against it. Same redistribution caveat applies.

## lc0 and the Maia weights (GPL-3.0)

> https://github.com/LeelaChessZero/lc0 · https://github.com/CSSLab/maia-chess

The human-like bots run [lc0](https://github.com/LeelaChessZero/lc0) (GPL-3.0), built from a pinned release tag in the Docker image, with the [Maia](https://github.com/CSSLab/maia-chess) network weights (GPL-3.0), downloaded at a pinned commit and checked by sha256. Like Stockfish, lc0 runs as a separate process over UCI. Same redistribution caveat applies.

## Board move sounds (CC0)

`web/src/assets/sounds/board-move.wav` and `board-capture.wav` are cut from
[“Chess Pieces Move (Close)”](https://freesound.org/people/JJTaynos/sounds/733927/) by **JJTaynos** on Freesound,
released under [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) (public-domain dedication). CC0 needs no
attribution; it is credited here so the origin stays traceable. Each file is one click from that recording (at 24.41 s
and 40.95 s), 0.32 s long, high-passed at 60 Hz, faded out and loudness-matched — 48 kHz, 16-bit mono.

## Lichess puzzle database (CC0)

The tactic, mate and endgame tasks of the Learn section (`web/src/learn/content/*.json`, steps with a `src` field) are puzzles from the [Lichess puzzle database](https://database.lichess.org/#puzzles), released under [CC0](https://creativecommons.org/publicdomain/zero/1.0/). No permission or attribution is required; we keep each puzzle's id anyway, and the lesson page links to it on lichess.org. The lesson texts and all other positions are written for Patzer. The general tactic puzzles of the Train page (`server/src/chess/tacticsSet.json`, about 4,000 puzzles with their ids, solutions, ratings and theme tags, chosen by `scripts/build-tactics-set.mjs`) come from the same database, under the same license (it covers the whole export, solutions and metadata included); the page credits the database in its footer, and each puzzle links to its page on lichess.org once solved.

## Other notable dependencies

| Package | License |
| --- | --- |
| `react`, `react-dom` | MIT |
| `chess.js` | BSD-2-Clause |
| `hono` | MIT |
| `better-sqlite3` | MIT |
| `framer-motion` | MIT |
| `tailwindcss` | MIT |
| `bcryptjs` | MIT |
| `zod` | MIT |
| `lucide-react` | ISC |
| `i18next`, `react-i18next` | MIT |
| `canvas-confetti` | ISC |

Run `npm ls --all --json` and a license auditor (e.g. `license-checker`) for the full transitive list of any release.

## Vazirmatn font (SIL OFL 1.1)

`web/src/assets/fonts/Vazirmatn-wght.woff2` is the variable webfont of [Vazirmatn](https://github.com/rastikerdar/vazirmatn), Copyright 2015 The Vazirmatn Project Authors, licensed under the [SIL Open Font License 1.1](https://openfontlicense.org). It is used for the Persian interface. The full license text is next to the font in `web/src/assets/fonts/Vazirmatn-OFL.txt`; the font is bundled unmodified.

## Board themes and piece sets (lichess)

The image boards in `web/public/boards/` and the piece sets in `web/public/pieces/<set>/` are copied unmodified from [lichess-org/lila](https://github.com/lichess-org/lila) at commit [`5474991`](https://github.com/lichess-org/lila/tree/54749918facb37cac032feda8a8e62c3a14adae1), from `public/images/board/` and `public/piece/<set>/`. Authors and licenses are the ones lila's [`COPYING.md`](https://github.com/lichess-org/lila/blob/54749918facb37cac032feda8a8e62c3a14adae1/COPYING.md) gives; each file keeps its own license, not Patzer's MIT. Only sets with a license that allows redistribution were taken; lila's non-free and unlisted sets (alpha, chess7, companion, leipzig, reillycraig, riohacha, shahi-ivory-brown, governor, kosal, totoy, papercut) were left out, as were minimal-warmth (its SVGs embed `foreignObject`), mono (single-colour) and disguised.

The sets under **CC BY-NC-SA** may not be used commercially. Patzer is non-commercial; a fork that charges for it must drop those sets.

| Asset | Author | License |
| --- | --- | --- |
| Image boards: wood2, wood3, wood4, maple, maple2, marble, blue-marble, metal, leather, canvas (lila `canvas2`), green-plastic, newspaper, and their `thumbs/` swatches | the lila authors and [pirouetti](https://lichess.org/@/pirouetti) | [AGPLv3+](https://www.gnu.org/licenses/agpl-3.0.html) |
| cburnett (default) | [Colin M.L. Burnett](https://en.wikipedia.org/wiki/User:Cburnett) | [GPLv2+](https://www.gnu.org/licenses/gpl-2.0.txt) |
| merida | Armando Hernandez Marroquin | [GPLv2+](https://www.gnu.org/licenses/gpl-2.0.txt) |
| mpchess | [Maxime Chupin](https://github.com/chupinmaxime) | [GPLv3+](https://www.gnu.org/licenses/gpl-3.0.html) |
| letter | [usolando](https://lichess.org/@/usolando) | [AGPLv3+](https://www.gnu.org/licenses/agpl-3.0.html) |
| pirouetti | [pirouetti](https://lichess.org/@/pirouetti) | [AGPLv3+](https://www.gnu.org/licenses/agpl-3.0.html) |
| pixel | therealqtpi | [AGPLv3+](https://www.gnu.org/licenses/agpl-3.0.html) |
| chessnut | [Alexis Luengas](https://github.com/LexLuengas/chessnut-pieces) | [Apache 2.0](https://github.com/LexLuengas/chessnut-pieces/blob/master/LICENSE.txt) |
| fantasy, spatial, celtic | [Maurizio Monge](https://github.com/maurimo/chess-art) | [MIT](https://github.com/maurimo/chess-art/blob/main/LICENSE) |
| rhosgfx | [RhosGFX](https://rhosgfx.itch.io/) | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) |
| kiwen-suwi | [neverRare](https://github.com/neverRare) | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) |
| firi | [James Faure](https://github.com/jfaure/Firi-pieceset) | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) |
| shapes | [flugsio](https://github.com/flugsio/chess_shapes) | [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) |
| staunty, cardinal, tatiana, maestro, fresca, gioco, dubrovny, icpieces | sadsnake1 | [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/) |
| california | [Jerry S.](https://sites.google.com/view/jerrychess/home) | [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/) |
| caliente | [avi](https://github.com/avi-0/caliente) | [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/) |
| cooke | [fejfar](https://github.com/fejfar) | [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/) |
| anarcandy | [caderek](https://github.com/caderek) | [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/) |
| horsey | cham, michael1241 | [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/) |
| chessboart | [Michał Fudalej / ChessboArt](https://chessboart.com) | [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/) |
| xkcd | [Randall Munroe](https://xkcd.com/about) | [CC BY-NC-SA 2.5](https://xkcd.com/license.html) |

The flat-colour boards (green, wood, blue, brown, purple, grey, olive, sand) are drawn by Patzer's own CSS from two colours each and need no credit.
