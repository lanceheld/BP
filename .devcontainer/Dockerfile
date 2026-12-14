# Linux dev environment for BP (Tauri 2 + Rust + Node + pnpm).
# The build context is the repo root, so the Node and pnpm versions come from
# the files that already pin them.
FROM mcr.microsoft.com/devcontainers/rust:1-bookworm

# Tauri 2 Linux build deps. Playwright's are installed by post-create.sh.
RUN apt-get update && export DEBIAN_FRONTEND=noninteractive \
    && apt-get install -y --no-install-recommends \
        build-essential curl wget file pkg-config xz-utils \
        libwebkit2gtk-4.1-dev libxdo-dev libssl-dev \
        libayatana-appindicator3-dev librsvg2-dev \
    && rm -rf /var/lib/apt/lists/*

COPY .node-version /tmp/bp/
RUN NODE_VERSION="$(tr -d '[:space:]' < /tmp/bp/.node-version)" \
    && ARCH="$(dpkg --print-architecture)" \
    && case "$ARCH" in amd64) NARCH=x64 ;; arm64) NARCH=arm64 ;; *) echo "unsupported arch $ARCH"; exit 1 ;; esac \
    && curl -fsSL -o /tmp/node.tar.xz "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-${NARCH}.tar.xz" \
    && tar -xJf /tmp/node.tar.xz -C /usr/local --strip-components=1 \
    && rm /tmp/node.tar.xz \
    && node --version && npm --version

# Node no longer ships corepack, so install the pinned pnpm with npm.
COPY package.json /tmp/bp/
RUN npm install -g "$(node -p 'require("/tmp/bp/package.json").packageManager.split("+")[0]')" \
    && pnpm --version
