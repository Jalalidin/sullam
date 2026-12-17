# Sullam: one container serves the web app, the API, live events and the MCP and A2A endpoints.
# Build:  docker build -t sullam .   (one organisation's pack: --build-arg SHIP_PACKS=<pack>)
# Run:    docker run -d --init --restart unless-stopped -p 4310:4310 -v sullam-data:/app/data sullam
#         (--init reaps the programs Sullam starts, such as local agents and the speech helper, when they end)
#         (the restart policy brings Sullam back after a restore from Settings → Backups; see docs/INSTALL.md)
FROM node:24-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev
# Only the packs this image is for, without the private name lists the privacy check reads.
ARG SHIP_PACKS=starter,demo-municipal
RUN cd packs && for d in */; do case ",$SHIP_PACKS," in *",${d%/},"*) ;; *) rm -rf "$d" ;; esac; done && rm -f */private_terms.txt /app/.private-terms.txt

FROM node:24-slim
# ffmpeg turns recordings into the audio speech-to-text needs. Leave it out (and set
# SULLAM_SPEECH=off) for a smaller image; recordings then need a transcript file.
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production \
    SULLAM_HOST=0.0.0.0 \
    SULLAM_PORT=4310 \
    SULLAM_DATA_DIR=/app/data \
    SULLAM_MODELS_DIR=/app/models
# The office clock when nobody sets a zone. -e TZ=UTC is one UTC clock on purpose.
ENV TZ=Asia/Dubai
# A single shipped pack other than the demo: also run with -e SULLAM_PACK_DIR=packs/<id>.
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/server ./server
COPY --from=build /app/packs ./packs
COPY --from=build /app/docs ./docs
# The demo's sample local agent (the letter checker) runs from here.
COPY --from=build /app/scripts/agents ./scripts/agents
COPY --from=build /app/package.json /app/tsconfig.json ./
RUN mkdir -p /app/data /app/models && chown -R node:node /app/data /app/models
USER node
VOLUME ["/app/data", "/app/models"]
EXPOSE 4310
# The same port Sullam listens on: PORT wins over SULLAM_PORT, as in server/config.ts.
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||process.env.SULLAM_PORT||4310)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "--import", "tsx", "server/index.ts"]
