# lightweight Node runtime
FROM node:lts-alpine

WORKDIR /app
COPY package*.json ./
RUN npm ci --only=production

COPY . .

# optional: healthcheck endpoint exists at /health (HTTP), but we keep default.
ENV PORT=3001
CMD ["node", "server.js"]
