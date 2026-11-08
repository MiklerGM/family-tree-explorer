# The explorer is static files; this image is Caddy with them baked in.
# Building here rather than on the host means the server needs only Docker.
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM caddy:2-alpine
COPY --from=build /app/dist /srv/tree
