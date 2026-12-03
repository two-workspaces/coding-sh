# coding.sh serve on Railway: the upstream release image, unmodified, plus one entrypoint
# script. The image is distroless (no shell), so the entrypoint is plain Node, run by the
# image's own node. It turns the template's two generated keys into serve's key variables,
# waits for Postgres, and shows a notice page instead of a crash loop when a variable is
# wrong. Everything (sessions, blobs, eval assets) lives in Postgres, so this service
# needs no volume.
FROM ghcr.io/jackulau/coding.sh:0.1.8

COPY railway-entrypoint.mjs /app/railway-entrypoint.mjs
ENV CODING_SH_HOST=0.0.0.0 \
    NO_UPDATE_NOTIFIER=1 \
    CODING_SH_NO_STAR_PROMPT=1
# The base image's entrypoint is node, so this runs /nodejs/bin/node /app/railway-entrypoint.mjs.
CMD ["/app/railway-entrypoint.mjs"]
