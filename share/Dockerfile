# The share server. docker build -t yogurt-share share && docker run -p 3100:3100 -e DATABASE_URL=postgres://... yogurt-share
FROM node:24.11.1-alpine
WORKDIR /share
RUN corepack enable
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --prod --frozen-lockfile --ignore-workspace
COPY src ./src
COPY drizzle ./drizzle
# without DATABASE_URL, a local database in /data (mount a volume to keep it)
RUN mkdir /data && chown node /data
ENV PORT=3100 SHARE_DATA_DIR=/data
EXPOSE 3100
USER node
CMD ["node", "src/main.ts"]
