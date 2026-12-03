# coding.sh serve on Railway: the upstream release image plus one entrypoint script and a
# one-line fix to the viewer's sign-in form (below). The image is distroless (no shell), so
# the entrypoint is plain Node, run by the image's own node. It turns the template's two
# generated keys into serve's key variables, waits for Postgres, and shows a notice page
# instead of a crash loop when a variable is wrong. Everything (sessions, blobs, eval
# assets) lives in Postgres, so this service needs no volume.
FROM ghcr.io/jackulau/coding.sh:0.1.8 AS upstream

# The sign-in page is served with "Referrer-Policy: no-referrer", so browsers post its key
# form with "Origin: null" (Fetch spec), and serve's same-origin check refuses that with
# 403 "forbidden origin": nobody can sign in with the form (0.1.8). Accept Origin "null"
# only when the browser itself says the post came from this same site (Sec-Fetch-Site is
# set by the browser; a web page can't forge it); cross-site posts stay refused. Every
# step is checked, so an upstream change fails the build instead of shipping silently.
# upgrade: skip
FROM busybox:1.37.0 AS patch
COPY --from=upstream /app /app
RUN set -e; \
    f=$(grep -l 'function checkOrigin(req, checkHost)' /app/*.mjs); [ "$(echo "$f" | wc -w)" -eq 1 ]; \
    grep -q '^function fetchSite(req)' "$f"; \
    [ "$(grep -c '^  if (origin === void 0) return;$' "$f")" -eq 1 ]; \
    sed -i 's/^  if (origin === void 0) return;$/  if (origin === void 0 || origin === "null" \&\& fetchSite(req) === "same-origin") return;/' "$f"; \
    grep -q '^  if (origin === void 0 || origin === "null" && fetchSite(req) === "same-origin") return;$' "$f"; \
    mkdir /out; cp "$f" /out/

FROM ghcr.io/jackulau/coding.sh:0.1.8
COPY --from=patch /out/ /app/
COPY railway-entrypoint.mjs /app/railway-entrypoint.mjs
ENV CODING_SH_HOST=0.0.0.0 \
    NO_UPDATE_NOTIFIER=1 \
    CODING_SH_NO_STAR_PROMPT=1
# The base image's entrypoint is node, so this runs /nodejs/bin/node /app/railway-entrypoint.mjs.
CMD ["/app/railway-entrypoint.mjs"]
