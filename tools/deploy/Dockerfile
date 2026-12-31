# Builds the documentation site and holds the Vercel CLI that uploads it.
# The build has no credentials. CI passes them only when it runs the finished image:
#
#   docker build --file tools/deploy/Dockerfile --build-arg REVISION="$(git rev-parse HEAD)" --tag ludic-site .
FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS cli
ENV VERCEL_TELEMETRY_DISABLED=1
RUN npm install --global --no-audit --no-fund vercel@69.12.0

FROM cli AS build
WORKDIR /site
COPY . .
RUN mkdir .vercel && cp tools/deploy/project.json .vercel/project.json
# The build context has no Git history, so the page footer takes its revision from here.
ARG REVISION
ENV VERCEL_GIT_COMMIT_SHA=$REVISION HUSKY=0
# Runs the install and build commands in vercel.json and applies its headers.
RUN test -n "$REVISION" && vercel build --prod --yes

FROM cli
WORKDIR /site
COPY --from=build --chown=node:node /site/.vercel .vercel
USER node
# Uploads the finished files. Vercel builds nothing.
CMD ["vercel", "deploy", "--prebuilt", "--prod", "--yes"]
