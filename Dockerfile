# ==============================================================================
# NETRA X - Multi-Stage Production Dockerfile (Frontend Bundle + FastAPI API)
# ==============================================================================

FROM node:20-alpine AS frontend-builder
WORKDIR /build/frontend

COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund

COPY frontend/ ./
# Build bundle using same-origin API routes when served directly inside Docker
ENV VITE_SAME_ORIGIN=true
ENV VITE_API_URL=""
RUN npm run build


FROM python:3.11-slim AS backend-runtime
WORKDIR /app

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PYTHONPATH=/app/backend \
    OMP_NUM_THREADS=1 \
    OPENBLAS_NUM_THREADS=1 \
    MKL_NUM_THREADS=1 \
    NUMEXPR_NUM_THREADS=1 \
    MALLOC_TRIM_THRESHOLD_=65536

# Runtime libs for OpenCV, PostgreSQL client, ReportLab Devanagari fonts, and healthchecks
RUN apt-get update && apt-get install -y --no-install-recommends \
    libgl1 \
    libglib2.0-0 \
    libpq5 \
    curl \
    fonts-dejavu-core \
    fonts-noto-core \
    && rm -rf /var/lib/apt/lists/*

COPY requirements.txt /app/requirements.txt
RUN pip install --no-cache-dir --upgrade pip \
    && pip install --no-cache-dir --index-url https://download.pytorch.org/whl/cpu torch torchvision \
    && pip install --no-cache-dir -r /app/requirements.txt

COPY backend/ /app/backend/
COPY main.py run_backend.py /app/

# Overlay freshly built frontend bundle into backend/static served by FastAPI
RUN rm -rf /app/backend/static && mkdir -p /app/backend/static
COPY --from=frontend-builder /build/frontend/dist/ /app/backend/static/

RUN mkdir -p /app/backend/uploads /app/backend/reports /app/backend/exports /app/backend/data

WORKDIR /app/backend
EXPOSE 8000

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "1", "--limit-concurrency", "4"]

