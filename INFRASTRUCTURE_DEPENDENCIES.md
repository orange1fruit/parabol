# Инфраструктурные зависимости Parabol

Отчёт подготовлен по итогам адаптации upstream-репозитория `ParabolInc/parabol`, ветка `master`, версия приложения `13.20.0`, под запуск без `pgvector`. Фокус документа — инфраструктура для локального запуска: базы данных, Qdrant, Redis-compatible сервисы, фоновые процессы, хранилища, observability и опциональные интеграции.

## Must

### PostgreSQL

PostgreSQL является основной реляционной базой данных Parabol. После адаптации он больше не требует расширение `pgvector`: обычный PostgreSQL хранит бизнес-данные, embedding metadata, chunk rows, full-text индексы и очередь embedder jobs.

- Dev image: `postgres:18-trixie`
- Порт: `5432`
- Основные переменные окружения:
  - `POSTGRES_HOST`
  - `POSTGRES_PORT`
  - `POSTGRES_DB`
  - `POSTGRES_USER`
  - `POSTGRES_PASSWORD`
  - `POSTGRES_USE_PGVECTOR=false`
- Роль: основное персистентное хранилище, metadata/chunk storage, full-text search и job queue.

### Qdrant

Qdrant используется как vector database вместо `pgvector`. Embedding vectors хранятся в Qdrant collections, а PostgreSQL остаётся источником metadata, RBAC и keyword/full-text search.

- Dev image: `qdrant/qdrant:v1.18.0`
- Порты: `6333` REST/UI, `6334` gRPC
- Основные переменные окружения:
  - `VECTOR_STORE_PROVIDER=qdrant`
  - `QDRANT_URL=http://localhost:6333`
  - `QDRANT_API_KEY`
  - `QDRANT_COLLECTION_PREFIX=parabol`
- Роль: vector storage/search для semantic search, template search и related discussion matching.

### Valkey / Redis-compatible service

Valkey используется как Redis-compatible инфраструктурный сервис. В стандартном локальном compose отдельного Kafka, RabbitMQ или NATS нет; роль cache/pubsub/coordination закрывает именно Valkey/Redis-compatible слой.

- Dev image: `valkey/valkey:9.0-alpine`
- Порт: `6379`
- Основные переменные окружения:
  - `REDIS_URL`
  - `REDIS_PASSWORD`
  - опциональные Redis TLS-переменные
- Роль: cache, pub/sub, distributed coordination/locking.
- В server dependencies присутствуют Redis-related клиенты и механизмы, включая `ioredis` и `@sesamecare-oss/redlock`.

### Docker Compose

Docker Compose нужен для стандартного локального запуска инфраструктуры командой `pnpm db:start`.

- Compose-файл: `docker/stacks/development/docker-compose.yml`
- Поднимает локальные инфраструктурные сервисы: PostgreSQL, Qdrant, Valkey, pgAdmin, Redis Commander, Datadog agent и Text Embeddings Inference.
- Если PostgreSQL, Qdrant и Valkey запускаются вручную или во внешней среде, Docker Compose не обязателен, но переменные окружения приложения должны указывать на эти сервисы.

## Should / Feature-dependent

### Hugging Face Text Embeddings Inference

Сервис нужен для embedding/vector-related возможностей. В стандартном dev compose он включён, но для минимального локального запуска базового приложения может быть отключаемым, если не запускать embedding-related функциональность.

- Dev image: `ghcr.io/huggingface/text-embeddings-inference:cpu-1.8`
- Порт: `3040`
- Модель по умолчанию: `Svenni551/Qwen3-Embedding-0.6B-ONNX-INT8`
- Связанная переменная окружения: `AI_EMBEDDING_MODELS`
- Практическое замечание: сервис может требовать заметно больше памяти, чем PostgreSQL и Valkey.

### Локальное файловое хранилище

По умолчанию Parabol может использовать локальное файловое хранилище без отдельного инфраструктурного сервиса.

- Переменная окружения: `FILE_STORE_PROVIDER=local`
- Роль: хранение файлов и ассетов в локальной среде разработки.
- Для production-like окружений лучше использовать object storage.

### Фоновые cron-like jobs внутри приложения

Отдельный внешний scheduler в стандартной локальной инфраструктуре не требуется. Расписание фоновых задач задаётся переменными окружения и выполняется внутри процессов приложения.

- Примеры переменных:
  - `CHRONOS_BATCH_EMAILS`
  - `CHRONOS_SCHEDULE_JOBS`
  - `CHRONOS_UPDATE_TOKENS`
  - `CHRONOS_PROCESS_RECURRENCE`
  - `CHRONOS_AUTOPAUSE`
  - `CHRONOS_PRUNE_PG`
- Роль: периодические задачи приложения, включая batch email, recurrence processing, token refresh и обслуживание данных.

## Nice to have / Optional

### S3 / GCS object storage

Object storage не нужен для базового локального запуска, но полезен для production-like конфигурации и долговременного хранения файлов.

- Поддерживаемые значения: `FILE_STORE_PROVIDER=local | s3 | gcs`
- Для S3:
  - `AWS_ACCESS_KEY_ID`
  - `AWS_SECRET_ACCESS_KEY`
  - `AWS_REGION`
  - `AWS_S3_BUCKET`
- Для GCS:
  - `GOOGLE_GCS_BUCKET`
  - Google Cloud credentials

### CDN

CDN опционален и нужен для production-style доставки build/assets/files.

- Основные переменные:
  - `CDN_BASE_URL`
  - `PROXY_CDN`

### pgAdmin

pgAdmin — удобный UI для инспекции локального PostgreSQL. Это вспомогательный dev-only сервис.

- Dev image: `dpage/pgadmin4:8.9`
- Порт: `5050`
- Переменные:
  - `PGADMIN_DEFAULT_EMAIL`
  - `PGADMIN_DEFAULT_PASSWORD`

### Redis Commander

Redis Commander — удобный UI для инспекции Valkey/Redis. Это вспомогательный dev-only сервис.

- Dev image: `ghcr.io/joeferner/redis-commander:0.9.1`
- Порт: `8081`

### Datadog

Datadog agent присутствует в локальном compose, но для базовой разработки не обязателен.

- Dev image: `gcr.io/datadoghq/agent:7`
- Порт: `8126`
- Основные переменные:
  - `DD_TRACE_AGENT_URL`
  - `DD_TRACE_ENABLED`
  - `DD_APM_ENABLED`
  - `DD_API_KEY`

### Prometheus metrics

Prometheus endpoint опционален и нужен только если требуется локально проверять метрики приложения.

- Основные переменные:
  - `ENABLE_METRICS`
  - `METRICS_PORT=9090`

### Внешние SaaS-интеграции

Для базового локального запуска не требуются. Нужны только при разработке или проверке соответствующих функций.

- Примеры интеграций:
  - Mailgun / Google mail / SMTP
  - Stripe
  - Slack
  - GitHub
  - GitLab
  - Jira / Atlassian
  - Linear
  - Mattermost
  - Zoom
  - OpenAI
  - Recall.ai

## Что не требуется

В стандартной локальной конфигурации Parabol не требует отдельные сервисы:

- Kafka
- RabbitMQ
- NATS
- Temporal
- Elasticsearch / OpenSearch
- pgvector
- MinIO для стандартного локального запуска

Если нужна production-like конфигурация object storage, можно использовать S3 или GCS. MinIO может быть выбран как S3-compatible замена в собственной инфраструктуре, но в стандартном локальном setup Parabol он не описан как обязательная зависимость.

## Вывод

Минимальный инфраструктурный стек для локального запуска Parabol:

- PostgreSQL без pgvector
- Qdrant
- Valkey / Redis-compatible service
- Docker Compose как удобный способ поднять эти сервисы локально

Отдельного брокера сообщений в стандартной конфигурации нет. Роль cache, pub/sub, coordination и locking выполняет Valkey/Redis-compatible слой. Для embedding/vector-related возможностей дополнительно нужны Qdrant и `text-embeddings-inference`, а для production-like файлового хранения — S3 или GCS.
