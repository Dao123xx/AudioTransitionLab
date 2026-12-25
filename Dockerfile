FROM node:22-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
    ffmpeg \
    ca-certificates \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY . .

ENV AUDIOLAB_CLOUD=1
ENV HOST=0.0.0.0
EXPOSE 8080

CMD ["node", "bin/audiolab.mjs", "ui", "--no-open"]
