# Tidebreak: static game files plus the Gemini radio endpoint. Standard library only.
FROM python:3.12-slim
WORKDIR /app
COPY index.html server.py ./
COPY src ./src
COPY vendor ./vendor
COPY media ./media
ENV PYTHONUNBUFFERED=1 HOST=0.0.0.0 PORT=8080
USER nobody
CMD ["python", "server.py"]
