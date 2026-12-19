FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3002 SCIM_DB=/data/scim.db
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && mkdir /data && chown node:node /data
COPY src ./src
USER node
VOLUME /data
EXPOSE 3002
CMD ["node", "--disable-warning=ExperimentalWarning", "src/server.js"]
