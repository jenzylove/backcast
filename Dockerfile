FROM node:24-slim
WORKDIR /app
COPY package.json ./
COPY src ./src
COPY miners ./miners
ENV NODE_ENV=production
EXPOSE 8080
CMD ["node", "src/server.mjs"]
