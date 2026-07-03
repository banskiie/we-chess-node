# All-in-one production image, shared by both the api and worker services in
# docker-compose.prod.yml (they run this same image with different commands —
# see that file). Not optimized for minimal size; optimized for "just works".

FROM node:20-alpine

# Prisma's query engine binary needs OpenSSL present on Alpine.
RUN apk add --no-cache openssl

WORKDIR /app

# Install deps first so this layer is cached across source-only changes.
COPY package.json package-lock.json ./
RUN npm ci

COPY . .

# Generate the Prisma client against THIS image's OS/libc (never copy a
# client generated on a different platform, e.g. your Windows dev machine).
RUN npx prisma generate

EXPOSE 8001

# Default command — docker-compose.prod.yml overrides this per-service
# (api runs migrations first, worker runs the analysis worker instead).
CMD ["node", "src/server.js"]
