FROM nginx:1.31.10-alpine@sha256:7fc0fb4af7bf006aeb31aea88069976060f8f0a0a86b667126742cc17f4e31ae

COPY --chmod=644 nginx/default.conf /etc/nginx/conf.d/default.conf
COPY --chmod=644 public/index.html /usr/share/nginx/html/index.html
COPY --chmod=644 public/styles.css /usr/share/nginx/html/styles.css
COPY --chmod=644 public/api.js /usr/share/nginx/html/api.js
COPY --chmod=644 public/main.js /usr/share/nginx/html/main.js
USER 101:101
EXPOSE 8081
