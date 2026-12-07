# ---- frontend build ----
FROM node:20-bookworm-slim AS frontend
WORKDIR /app/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
ENV API_ORIGIN=http://127.0.0.1:8080
RUN npm run build

# ---- backend build ----
FROM rust:1-bookworm AS backend
WORKDIR /app/backend
COPY backend/ ./
RUN cargo build --release

# ---- runtime ----
FROM node:20-bookworm-slim
WORKDIR /app
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/*
COPY --from=backend /app/backend/target/release/drashyam-web-backend /usr/local/bin/
COPY --from=frontend /app/frontend ./
COPY start.sh /start.sh
RUN chmod +x /start.sh && chown -R node:node /app
ENV API_ORIGIN=http://127.0.0.1:8080 \
    NODE_ENV=production
USER node
EXPOSE 3000
CMD ["/start.sh"]
