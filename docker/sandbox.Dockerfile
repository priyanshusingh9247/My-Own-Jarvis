FROM python:3.15-alpine

# Install Node.js for isolated JS/Node coding-lab verification (zero extra network/root tooling)
RUN apk add --no-cache nodejs \
    && rm -rf /var/cache/apk/* \
    && mkdir -p /sandbox \
    && chown -R 65534:65534 /sandbox

WORKDIR /sandbox
USER 65534:65534

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PYTHONNOUSERSITE=1 \
    HOME=/tmp \
    TMPDIR=/tmp

CMD ["python3", "-I", "-V"]
