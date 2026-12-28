# Image officielle Playwright : Chromium et ses dépendances système sont déjà installés.
FROM mcr.microsoft.com/playwright:v1.66.1-noble

ENV NODE_ENV=production \
    SCRIBCAPTURE_NO_OPEN=1 \
    SCRIBCAPTURE_BROWSER_PATH=/usr/local/bin/chromium

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

COPY . .

# Rend le Chromium embarqué accessible sous un chemin stable.
RUN CHROME_BIN="$(find /ms-playwright -type f \( -path '*/chrome-linux/chrome' -o -path '*/chrome-linux64/chrome' \) | head -n 1)" \
    && test -n "$CHROME_BIN" \
    && ln -sf "$CHROME_BIN" /usr/local/bin/chromium

EXPOSE 3000

CMD ["node", "server.js"]
