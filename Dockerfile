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

# SQLite database and artifacts live here. Create it owned by the unprivileged "node" user with
# mode 0700 so a fresh named volume is writable only by that user; /data is the only path the
# process writes to.
RUN mkdir -p /data && chown node:node /data && chmod 700 /data
VOLUME /data

USER node

ENV JACKFIELD_DATA=/data \
    JACKFIELD_HOST=0.0.0.0 \
    JACKFIELD_PORT=4340

EXPOSE 4340

# The container binds 0.0.0.0, so authentication is always enforced.
# - JACKFIELD_TOKEN set: Node sends it in the X-Jackfield-Token header and expects HTTP 200 with
#   the JSON health payload. The token is read from the environment, never passed on a command
#   line, so it does not show up in the container's process list.
# - No JACKFIELD_TOKEN: the CLI creates a token at startup, so an unauthenticated /api/healthz
#   answers 401. A 401 proves the HTTP server is up and answering; a stopped server fails both
#   probes.
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD ["node", "-e", "const http=require('http');const token=process.env.JACKFIELD_TOKEN||'';const req=http.get({host:'127.0.0.1',port:4340,path:'/api/healthz',headers:token?{'X-Jackfield-Token':token}:{}},res=>{let body='';res.setEncoding('utf8');res.on('data',chunk=>{body+=chunk});res.on('end',()=>{if(!token){process.exit(res.statusCode===401?0:1);return}let data;try{data=JSON.parse(body)}catch{process.exit(1);return}process.exit(data&&data.ok===true&&data.name==='jackfield'?0:1)})});req.setTimeout(2500,()=>{req.destroy();process.exit(1)});req.on('error',()=>process.exit(1))"]

# The base image ships a docker-entrypoint wrapper meant for root-to-node privilege dropping.
# This image is already USER node, so drop the wrapper and exec the bundle directly as PID 1.
ENTRYPOINT []

CMD ["node", "jackfield.js", "--host", "0.0.0.0", "--port", "4340", "--no-open", "--data", "/data"]
