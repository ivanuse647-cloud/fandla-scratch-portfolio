FROM node:24-slim
WORKDIR /app
COPY --chown=node:node . .
RUN mkdir -p /data && chown node:node /data
USER node
ENV PORT=3000 DB_PATH=/data/community.sqlite
EXPOSE 3000
CMD ["node","server/start.js"]
