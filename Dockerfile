FROM registry.cn-heyuan.aliyuncs.com/leo03w/node:22-bookworm-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm install
COPY . .
RUN npm run build

FROM registry.cn-heyuan.aliyuncs.com/leo03w/node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production

#COPY chsrc-x64-linux /usr/bin/chsrc-x64-linux
#RUN chmod +x /usr/bin/chsrc-x64-linux
#RUN chsrc-x64-linux set debian bfsu



RUN apt-get update \
  && apt-get install -y --no-install-recommends ipmitool ca-certificates \
  && rm -rf /var/lib/apt/lists/*
COPY package*.json ./
RUN npm install --omit=dev
COPY --from=build /app/dist ./dist
COPY server ./server
EXPOSE 8730
CMD ["node", "--no-warnings", "server/index.js"]
