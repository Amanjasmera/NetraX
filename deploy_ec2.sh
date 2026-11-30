#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# NETRA X - Automated Ubuntu EC2 Deployment Script (PostgreSQL + Systemd)
# ==============================================================================
# Installs PostgreSQL & system dependencies, creates the netrax_db database
# (and configured PostgreSQL role), writes DATABASE_URL & S3/runtime vars to
# .env, installs Python dependencies, and starts PostgreSQL + netrax.service
# automatically on boot.
# ==============================================================================

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_USER="${APP_USER:-${SUDO_USER:-$(whoami)}}"
ENV_FILE="${APP_DIR}/.env"

DB_NAME="${DB_NAME:-netrax_db}"
DB_USER="${DB_USER:-postgres}"
DB_PASS="${DB_PASS:-postgres}"
DB_HOST="${DB_HOST:-127.0.0.1}"
DB_PORT="${DB_PORT:-5432}"

S3_BUCKET_NAME="${S3_BUCKET_NAME:-${AWS_S3_BUCKET:-netra-x}}"
AWS_S3_BUCKET="${AWS_S3_BUCKET:-${S3_BUCKET_NAME}}"
AWS_REGION="${AWS_REGION:-ap-southeast-2}"
S3_MODEL_KEY="${S3_MODEL_KEY:-best_model.pth}"

echo "==> [1/6] Installing system packages (PostgreSQL, Python, OpenCV runtime)..."
sudo apt-get update -y
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y \
    python3 \
    python3-venv \
    python3-pip \
    postgresql \
    postgresql-contrib \
    libgl1 \
    libglib2.0-0 \
    curl \
    openssl

echo "==> [2/6] Enabling and starting PostgreSQL service..."
sudo systemctl enable postgresql
sudo systemctl start postgresql

# Wait until PostgreSQL accepts connections
for i in {1..15}; do
    if sudo -u postgres pg_isready -q; then
        break
    fi
    sleep 1
done

echo "==> [3/6] Ensuring PostgreSQL role '${DB_USER}' and database '${DB_NAME}' exist..."
ROLE_EXISTS="$(sudo -u postgres psql -tAc "SELECT 1 FROM pg_roles WHERE rolname='${DB_USER}'")"
if [[ "${ROLE_EXISTS}" != "1" ]]; then
    sudo -u postgres psql -v ON_ERROR_STOP=1 -c "CREATE USER ${DB_USER} WITH PASSWORD '${DB_PASS}';"
    echo "    Created PostgreSQL role '${DB_USER}'."
else
    sudo -u postgres psql -v ON_ERROR_STOP=1 -c "ALTER USER ${DB_USER} WITH PASSWORD '${DB_PASS}';"
    echo "    Configured password for PostgreSQL role '${DB_USER}'."
fi

DB_EXISTS="$(sudo -u postgres psql -tAc "SELECT 1 FROM pg_database WHERE datname='${DB_NAME}'")"
if [[ "${DB_EXISTS}" != "1" ]]; then
    sudo -u postgres psql -v ON_ERROR_STOP=1 -c "CREATE DATABASE ${DB_NAME} OWNER ${DB_USER};"
    echo "    Created PostgreSQL database '${DB_NAME}'."
else
    echo "    PostgreSQL database '${DB_NAME}' already exists."
fi

sudo -u postgres psql -v ON_ERROR_STOP=1 -c "GRANT ALL PRIVILEGES ON DATABASE ${DB_NAME} TO ${DB_USER};"
sudo -u postgres psql -v ON_ERROR_STOP=1 -d "${DB_NAME}" -c "ALTER SCHEMA public OWNER TO ${DB_USER};"
sudo -u postgres psql -v ON_ERROR_STOP=1 -d "${DB_NAME}" -c "GRANT ALL ON SCHEMA public TO ${DB_USER};"

echo "==> [4/6] Writing environment configuration to ${ENV_FILE}..."
DATABASE_URL_VALUE="postgresql://${DB_USER}:${DB_PASS}@${DB_HOST}:${DB_PORT}/${DB_NAME}"

SECRET_KEY_VALUE=""
if [[ -f "${ENV_FILE}" ]] && grep -qE "^SECRET_KEY=" "${ENV_FILE}"; then
    SECRET_KEY_VALUE="$(grep -E "^SECRET_KEY=" "${ENV_FILE}" | head -n1 | cut -d'=' -f2-)"
fi
if [[ -z "${SECRET_KEY_VALUE}" ]]; then
    SECRET_KEY_VALUE="$(openssl rand -hex 32)"
fi

upsert_env() {
    local key="$1"
    local val="$2"
    if [[ -f "${ENV_FILE}" ]] && grep -qE "^${key}=" "${ENV_FILE}"; then
        sed -i "s|^${key}=.*|${key}=${val}|" "${ENV_FILE}"
    else
        echo "${key}=${val}" >> "${ENV_FILE}"
    fi
}

touch "${ENV_FILE}"
upsert_env "DATABASE_URL" "${DATABASE_URL_VALUE}"
upsert_env "S3_BUCKET_NAME" "${S3_BUCKET_NAME}"
upsert_env "AWS_S3_BUCKET" "${AWS_S3_BUCKET}"
upsert_env "AWS_REGION" "${AWS_REGION}"
upsert_env "S3_MODEL_KEY" "${S3_MODEL_KEY}"
upsert_env "SECRET_KEY" "${SECRET_KEY_VALUE}"
upsert_env "ALGORITHM" "HS256"
upsert_env "PORT" "8000"
upsert_env "HOST" "0.0.0.0"
upsert_env "DEVICE" "cpu"

chown "${APP_USER}:${APP_USER}" "${ENV_FILE}"
chmod 600 "${ENV_FILE}"

echo "==> [5/6] Setting up Python virtual environment and dependencies..."
if [[ ! -d "${APP_DIR}/.venv" ]]; then
    python3 -m venv "${APP_DIR}/.venv"
fi
"${APP_DIR}/.venv/bin/pip" install --upgrade pip
"${APP_DIR}/.venv/bin/pip" install -r "${APP_DIR}/requirements.txt"
chown -R "${APP_USER}:${APP_USER}" "${APP_DIR}/.venv"

echo "==> [6/6] Configuring and starting systemd service (netrax.service)..."
SERVICE_FILE="/etc/systemd/system/netrax.service"
sudo tee "${SERVICE_FILE}" >/dev/null <<EOF
[Unit]
Description=NETRA X FastAPI Diagnostic Backend
After=network.target postgresql.service
Requires=postgresql.service

[Service]
Type=simple
User=${APP_USER}
Group=${APP_USER}
WorkingDirectory=${APP_DIR}
EnvironmentFile=${ENV_FILE}
Environment="PYTHONPATH=${APP_DIR}/backend"
ExecStart=${APP_DIR}/.venv/bin/uvicorn app.main:app --host 0.0.0.0 --port 8000
Restart=always
RestartSec=5
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=multi-user.target
EOF

sudo systemctl daemon-reload
sudo systemctl enable netrax.service
sudo systemctl restart netrax.service

echo "==> Verifying netrax.service and health endpoint..."
sleep 3
sudo systemctl is-active --quiet netrax.service
curl -sf http://127.0.0.1:8000/api/v1/health && echo ""
echo "Deployment complete! PostgreSQL and NETRA X are running on port 8000 and enabled on boot."
