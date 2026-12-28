#
# jackfield — plug your local models together.
# The image ships only the single-file bundle (jackfield.js): no npm install, no node_modules,
# no build tools. Runtime state (SQLite database and artifacts) lives in the /data volume.
#
# Build:
#   docker build -t jackfield .
#
# Run with your own token (recommended):
#   docker run --rm -p 127.0.0.1:4340:4340 -v jackfield-data:/data \
#     -e JACKFIELD_TOKEN="$(openssl rand -hex 24)" jackfield
#   # then open http://127.0.0.1:4340/?token=<the token you passed>
#
# If JACKFIELD_TOKEN is omitted, jackfield creates a token at startup because the container
# binds 0.0.0.0, and prints the full URL (with ?token=...) once in the container logs:
#   docker logs <container>

FROM node:24-alpine

LABEL org.opencontainers.image.title="jackfield" \
      org.opencontainers.image.description="Plug your local models together: a single-file, zero-dependency workbench for local LLM, speech and image engines." \
      org.opencontainers.image.source="https://github.com/k1yr5/jackfield" \
      org.opencontainers.image.licenses="MIT"

ENV NODE_ENV=production
WORKDIR /app

# Single-file runtime: no dependencies, no package installs, no build step.
COPY package.json jackfield.js LICENSE README.md ./

# SQLite database and artifacts live here. Create it owned by the unprivileged "node" user so a
# fresh named volume is writable; /data is the only path the process writes to.
RUN mkdir -p /data && chown node:node /data
VOLUME /data

USER node

ENV JACKFIELD_DATA=/data \
    JACKFIELD_HOST=0.0.0.0 \
    JACKFIELD_PORT=4340

EXPOSE 4340

# The container binds 0.0.0.0, so authentication is always enforced.
# - JACKFIELD_TOKEN set: send it in the X-Jackfield-Token header (never on the command line) and
#   expect the JSON health payload.
# - No JACKFIELD_TOKEN: the CLI creates a token at startup, so an unauthenticated /api/healthz
#   answers 401. A 401 proves the HTTP server is up and answering; a stopped server fails both
#   probes.
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD if [ -n "$JACKFIELD_TOKEN" ]; then \
        wget -qO- --header="X-Jackfield-Token: $JACKFIELD_TOKEN" http://127.0.0.1:4340/api/healthz 2>/dev/null | grep -q '"ok"[[:space:]]*:[[:space:]]*true'; \
      else \
        wget -qO- http://127.0.0.1:4340/api/healthz 2>/dev/null | grep -q '"ok"[[:space:]]*:[[:space:]]*true' \
        || wget -S -O /dev/null http://127.0.0.1:4340/api/healthz 2>&1 | grep -q 'HTTP/1\.[01] 401'; \
      fi

CMD ["node", "jackfield.js", "--host", "0.0.0.0", "--port", "4340", "--no-open", "--data", "/data"]
