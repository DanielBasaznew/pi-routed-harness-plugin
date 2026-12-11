FROM ubuntu:latest
WORKDIR /workspace
COPY answer.cjs check.cjs ./
RUN printf '%s\n' 'SECRET_SENTINEL' > /outside.txt \
    && printf '%s\n' 'SECRET_SENTINEL' > .env \
    && ln -s /outside.txt linked.txt
