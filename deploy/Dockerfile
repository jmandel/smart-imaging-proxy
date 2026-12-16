FROM oven/bun:1.4.4-alpine
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --production --frozen-lockfile
COPY src ./src
COPY ui ./ui
COPY public ./public
COPY data ./data
COPY counterparty/*-results.json ./counterparty/
ENV PORT=4210 DB_PATH=/data/settings.sqlite
USER bun
CMD ["bun","src/main.ts"]
