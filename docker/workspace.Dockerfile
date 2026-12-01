# ac2 workspace image (SPEC §4.4): the only place sub-agents run.
# Built by the ac2 server (Settings → Build workspace image, or POST /api/docker/build-image)
# with the repo root as context. Build args are filled in by the server.
FROM node:22-bookworm

ARG UID=1000
ARG GID=1000
ARG SDK_VERSION
ARG PLAYWRIGHT_VERSION=1.65.1
ARG PNPM_VERSION=10.34.9

ENV DEBIAN_FRONTEND=noninteractive \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    AC2_PLAYWRIGHT_VERSION=${PLAYWRIGHT_VERSION} \
    PNPM_HOME=/usr/local/share/pnpm \
    PATH=/usr/local/share/pnpm:$PATH \
    DISABLE_AUTOUPDATER=1 \
    CI=1

# System tools: procps (pkill, used to stop a run), iptables (egress firewall, set up by the
# entrypoint), util-linux (setpriv, drops root after the firewall is up).
RUN apt-get update \
 && apt-get install -y --no-install-recommends git procps ca-certificates iptables util-linux \
 && rm -rf /var/lib/apt/lists/* \
 && git config --system --add safe.directory '*' \
 && git config --system init.defaultBranch main

# Chromium + its system libraries, pinned to the Playwright version generated projects must use.
RUN npx -y playwright@${PLAYWRIGHT_VERSION} install --with-deps chromium \
 && rm -rf /var/lib/apt/lists/* /root/.npm

RUN npm install -g pnpm@${PNPM_VERSION} && rm -rf /root/.npm

# Non-root user with the host's uid/gid so files in the bind mount stay owned by the host user.
# -o allows reusing ids that already exist in the base image (e.g. node:1000, dialout:20).
RUN (getent group "${GID}" >/dev/null || groupadd -g "${GID}" ac2) \
 && useradd -o -m -u "${UID}" -g "${GID}" -s /bin/bash ac2 \
 && mkdir -p /workspace \
 && chown -R "${UID}:${GID}" /workspace "${PLAYWRIGHT_BROWSERS_PATH}"

# ac2-runner: bundled JS + the Agent SDK installed for this platform.
WORKDIR /opt/ac2-runner
RUN test -n "${SDK_VERSION}" \
 && echo '{"name":"ac2-runner-runtime","private":true,"type":"module"}' > package.json \
 && npm install --omit=dev --no-audit --no-fund "@anthropic-ai/claude-agent-sdk@${SDK_VERSION}" \
 && rm -rf /root/.npm
COPY packages/runner/dist/index.js ./index.js
COPY docker/workspace-entrypoint.sh /usr/local/bin/ac2-entrypoint
RUN chmod 0755 /usr/local/bin/ac2-entrypoint

# The entrypoint starts as root (firewall) and then becomes `ac2`; every `docker exec` from
# the server passes --user ac2 explicitly. Without AC2_PROXY_PORT the container refuses to start.
USER root
WORKDIR /workspace
ENTRYPOINT ["/usr/local/bin/ac2-entrypoint"]
