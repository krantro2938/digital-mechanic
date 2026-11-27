FROM python:3.12-alpine
WORKDIR /app
COPY neurodvs/requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY neurodvs/ .
