FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    HOME=/tmp \
    HOST=0.0.0.0 \
    PORT=7860

WORKDIR /app

# Core serving dependencies only (no sklearn / playwright needed at runtime).
RUN pip install --no-cache-dir \
    "fastapi>=0.115" \
    "uvicorn>=0.30" \
    "duckdb>=1.1" \
    "pandas>=2.2" \
    "numpy>=1.26" \
    "pyarrow>=15.0"

COPY 02_数据与处理/处理后数据 /app/02_数据与处理/处理后数据
COPY 03_可视分析系统 /app/03_可视分析系统

RUN chmod -R a+rX /app

EXPOSE 7860

WORKDIR /app/03_可视分析系统
CMD ["sh", "-c", "python -B server.py"]
