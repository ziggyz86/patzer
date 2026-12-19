# Multi-stage build for chess: Node web build → tiny runtime with Stockfish.

# ---- Stage 1: build everything ----
FROM node:20-bookworm-slim AS builder
WORKDIR /app

# Native deps for better-sqlite3 compile
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 make g++ \
 && rm -rf /var/lib/apt/lists/*

# Workspace install — `npm ci` enforces the lockfile so the image is
# reproducible across machines and CI.
COPY package.json package-lock.json tsconfig.base.json ./
COPY server/package.json ./server/
COPY web/package.json ./web/
RUN npm ci --include=dev

# Sources
COPY server ./server
COPY web ./web

# Build server (TS → JS) and web (Vite → static dist)
RUN npm run build

# ---- Maia: lc0 + human-like weights (optional bots, see server/src/chess/maia.ts) ----
# lc0 from a pinned release tag, CPU-only (Eigen, header-only, so the runtime
# needs no extra packages). Built for baseline x86-64 rather than -march=native
# so the image runs on any VM CPU model; Maia is a tiny net played at
# `nodes 1`, so wider SIMD buys nothing that matters.
FROM debian:bookworm-slim AS maia
ARG LC0_TAG=v0.32.1
ARG LC0_COMMIT=fd71a2d921b689c5f479d3227c3806c8e272d9c5
ARG MAIA_COMMIT=749204cf5979ce7f8b0412e804a4ee7c83c49ff8
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates curl git g++ meson ninja-build pkg-config python3 libeigen3-dev zlib1g-dev \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /src
RUN git clone --depth 1 --branch "$LC0_TAG" https://github.com/LeelaChessZero/lc0.git \
 && test "$(git -C lc0 rev-parse HEAD)" = "$LC0_COMMIT"
RUN cd lc0 \
 && meson setup build --buildtype=release -Dgtest=false -Dnative_arch=false -Dpopcnt=false -Df16c=false \
      -Dblas=true -Dopenblas=false -Dmkl=false -Ddnnl=false -Donnx=false -Dcudnn=false -Dplain_cuda=false \
      -Dopencl=false -Dispc=false \
 && meson compile -C build lc0 \
 && install -D -s build/lc0 /opt/maia/lc0
# Weights (GPL-3, CSSLab/maia-chess), each checked against its sha256.
RUN mkdir -p /opt/maia/weights && cd /opt/maia/weights \
 && for r in 1100 1200 1300 1400 1500 1600 1700 1800 1900; do \
      curl -fsSL -o "maia-$r.pb.gz" "https://raw.githubusercontent.com/CSSLab/maia-chess/$MAIA_COMMIT/maia_weights/maia-$r.pb.gz"; \
    done \
 && printf '%s\n' \
    'e1cf1cd0c96b8a4fa6a275f4b9fd54ed1ffebf9fe44641b9fceded310e9619c4  maia-1100.pb.gz' \
    'ead4ba953f233ae732999ebc1e2b675378148527ebcfad2f0acbc5e4c224d98e  maia-1200.pb.gz' \
    '36195f87bf4761834baa0bf87472b18509a7261a9d7d6f1a8443261369a733f2  maia-1300.pb.gz' \
    'd5353ea6766356dad2d28920c6692f37a5f30963767f1a3105d33b4d0af011e8  maia-1400.pb.gz' \
    '35ab6f20421d59e1df3b17c5a5016947af4c6761368ef84044a9a9c7619a9a00  maia-1500.pb.gz' \
    'd2c9e5948581acf4b9fc0b1e720c5dc0fe64ce80cfc4a239d3f8a42e1176c876  maia-1600.pb.gz' \
    'd277eacd792d340a30abb464dc65127254e65cac57abca17facc469889b96478  maia-1700.pb.gz' \
    '0031ad7c4256b1fd09fbebd28418d644d68b26cd2a45df4967ccf5c7ec9c4965  maia-1800.pb.gz' \
    'e2f565f42d7cd9f122557e6dc4eb84e5bbaedceda1d404dc485d3611c7c97a12  maia-1900.pb.gz' \
    | sha256sum -c -

# ---- Stage 2: runtime ----
FROM node:20-bookworm-slim AS runtime
WORKDIR /app

# Stockfish from Debian repos — recent enough for our needs
RUN apt-get update && apt-get install -y --no-install-recommends \
    stockfish ca-certificates \
 && rm -rf /var/lib/apt/lists/*

# Install only production deps for the server workspace
COPY package.json package-lock.json ./
COPY server/package.json ./server/
RUN npm ci --omit=dev --workspace=server

# Copy built artifacts from builder
COPY --from=builder /app/server/dist ./server/dist
COPY --from=builder /app/web/dist ./web/dist

# CHANGELOG is read at runtime by /api/meta/changelog
COPY CHANGELOG.md ./CHANGELOG.md

# Maia bots: lc0 + weights. Needs only libstdc++ and zlib, both already here.
COPY --from=maia /opt/maia /opt/maia
ENV MAIA_LC0_PATH=/opt/maia/lc0 \
    MAIA_WEIGHTS_DIR=/opt/maia/weights

# Persistent data lives here — mount a volume to keep DB across container restarts
RUN mkdir -p /app/data && chown -R node:node /app/data
VOLUME ["/app/data"]

ENV NODE_ENV=production \
    PORT=8800 \
    HOST=0.0.0.0 \
    DB_PATH=/app/data/chess.db \
    STOCKFISH_PATH=/usr/games/stockfish

USER node
EXPOSE 8800
CMD ["node", "server/dist/index.js"]
