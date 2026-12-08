# ─── Build ───
FROM node:24-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY tsconfig*.json nest-cli.json prisma7.config.ts ./
COPY prisma ./prisma
COPY src ./src
# The address is only needed to exist; nothing connects during the build.
RUN DATABASE_URL=postgresql://build npm run build

# ─── Run ───
FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package*.json ./
RUN npm ci --omit=dev
COPY prisma7.config.ts ./
COPY prisma ./prisma
COPY --from=build /app/dist ./dist
# Only used by `npm run db:superadmin`
COPY --from=build /app/src/generated ./src/generated
EXPOSE 4000
CMD ["sh", "-c", "npx prisma migrate deploy && node dist/main"]
