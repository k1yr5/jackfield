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

# Nothing is installed or built inside the image at run time, so the package managers bundled with
# the base image (npm, npx, corepack) are removed from the filesystem: the container only ever runs
# `node jackfield.js`, and a process that somehow got code execution finds no package manager to
# fetch or run more code with. (They live in the base image layer, so this does not make the image
# smaller; it only takes the tools out of the merged filesystem the container sees.)
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
    /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
    /usr/local/bin/yarn /usr/local/bin/yarnpkg /usr/local/bin/pnpm \
    /root/.npm /root/.cache

# SQLite database and artifacts live here. Create it owned by the unprivileged "node" user with
# mode 0700 so a fresh named volume is writable only by that user; /data is the only path the
# process writes to. With a host bind mount instead of a named volume (-v "$PWD/data:/data"),
# make the host directory writable by uid 1000 (the node user): chown 1000:1000 data
RUN mkdir -p /data && chown node:node /data && chmod 700 /data
VOLUME /data

USER node

ENV JACKFIELD_DATA=/data \
    JACKFIELD_HOST=0.0.0.0 \
    JACKFIELD_PORT=4340

# Those variables are only the CLI's defaults: the flags in CMD below win over them. Overriding
# JACKFIELD_HOST, JACKFIELD_PORT or JACKFIELD_DATA alone therefore does NOT move the listener or
# the data directory — change the matching flag too (for example with `command:` in a Compose
# override or a derived image). The HEALTHCHECK probes 127.0.0.1:4340, so a CMD that selects a
# different --port also needs its own healthcheck.

EXPOSE 4340

# The container binds 0.0.0.0, so authentication is always enforced.
# - JACKFIELD_TOKEN set: Node first sends it in the X-Jackfield-Token header and expects HTTP 200
#   with the JSON health payload. The token is read from the environment, never passed on a
#   command line, so it does not show up in the container's process list. A token that cannot
#   travel unchanged in an HTTP header (characters outside Latin-1, control characters, or
#   leading/trailing spaces that headers trim) is exchanged once at /?token=... for the
#   jf_token session cookie, and the probe expects HTTP 200 with that cookie. A wrong token
#   fails both routes, so a 401 never counts as up while JACKFIELD_TOKEN is set.
# - No JACKFIELD_TOKEN: the CLI creates a token at startup, so an unauthenticated /api/healthz
#   answers 401. A 401 proves the HTTP server is up and answering; a stopped server fails both
#   probes.
# --timeout is 10s on purpose: every probe request gives up after 2.5s and the cookie fallback
# makes up to three sequential requests (probe with header, cookie exchange, probe with cookie),
# so a 3s Docker timeout would kill the script before its own timeouts finished. 10s covers the
# worst case (~7.5s) and still fits comfortably inside the 30s interval.
HEALTHCHECK --interval=30s --timeout=10s --start-period=10s --retries=3 \
  CMD ["node", "-e", "const http=require('http');const token=process.env.JACKFIELD_TOKEN||'';const done=ok=>process.exit(ok?0:1);const healthy=body=>{try{const d=JSON.parse(body);return Boolean(d&&d.ok===true&&d.name==='jackfield')}catch{return false}};const request=(path,headers,cb)=>{let req;try{req=http.get({host:'127.0.0.1',port:4340,path,headers},res=>{let body='';res.setEncoding('utf8');res.on('data',c=>{body+=c});res.on('end',()=>cb(res,body))})}catch{cb(null,'');return}req.setTimeout(2500,()=>{req.destroy();process.exit(1)});req.on('error',()=>process.exit(1))};const login=()=>request('/?token='+encodeURIComponent(token),{},res=>{const raw=res&&res.headers&&res.headers['set-cookie'];const pair=raw&&raw.map(c=>c.split(';')[0]).find(c=>c.startsWith('jf_token='));if(!pair){done(false);return}request('/api/healthz',{Cookie:pair},(r,b)=>done(Boolean(r&&r.statusCode===200&&healthy(b))))});if(!token){request('/api/healthz',{},res=>done(Boolean(res&&res.statusCode===401)))}else{request('/api/healthz',{'X-Jackfield-Token':token},(res,body)=>{if(res&&res.statusCode===200&&healthy(body))done(true);else login()})}"]

# The base image ships a docker-entrypoint wrapper meant for root-to-node privilege dropping.
# This image is already USER node, so drop the wrapper and exec the bundle directly as PID 1.
ENTRYPOINT []

# The bundle traps SIGTERM itself (it closes the server and exits 0). Naming SIGTERM explicitly
# keeps `docker stop` / `docker compose down` a graceful shutdown even if the base image's
# default stop signal ever changes.
STOPSIGNAL SIGTERM

CMD ["node", "jackfield.js", "--host", "0.0.0.0", "--port", "4340", "--no-open", "--data", "/data"]
