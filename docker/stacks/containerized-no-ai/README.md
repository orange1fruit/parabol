# Containerized no-AI stack

This stack builds one Parabol application image and runs it without AI, embeddings, Qdrant, or Text Embeddings Inference. It is intended as a local smoke test for a future Kubernetes deployment shape.

## Services

- `postgres`: PostgreSQL without pgvector
- `valkey`: Redis-compatible cache/pubsub service
- `predeploy`: one-shot migrations and asset preparation
- `web`: Parabol web and WebSocket server

## Run

```bash
docker compose -f docker/stacks/containerized-no-ai/docker-compose.yml build
docker compose -f docker/stacks/containerized-no-ai/docker-compose.yml up -d postgres valkey
docker compose -f docker/stacks/containerized-no-ai/docker-compose.yml run --rm predeploy
docker compose -f docker/stacks/containerized-no-ai/docker-compose.yml up -d web
```

The app listens on `http://localhost:3000`.

## SMTP through Yandex

The default stack uses `MAIL_PROVIDER=debug`, so emails are written to files inside the container. To send real mail through Yandex SMTP, generate a local ignored env file from macOS Keychain:

```bash
./docker/stacks/containerized-no-ai/generate-yandex-smtp-env.sh
docker compose --env-file dev/mail.smtp.env -f docker/stacks/containerized-no-ai/docker-compose.yml up -d web
docker compose -f docker/stacks/containerized-no-ai/docker-compose.yml logs --tail=120 web
```

The script reads the internet password item for `roman@kovenya.ru` from Keychain, writes `dev/mail.smtp.env`, and does not print the password or the full SMTP URL. Look for `SMTP Verification Complete` in the logs. After verification succeeds, set `MAIL_SMTP_DEBUG=false` in `dev/mail.smtp.env` to avoid startup SMTP probes.

## Kubernetes mapping

- `web` maps to a Deployment and Service.
- `predeploy` maps to a Job run before rollout.
- PostgreSQL and Valkey should be external managed services or dedicated StatefulSets.
- AI can be added later by enabling real `AI_EMBEDDING_MODELS`, running an `embedder` Deployment, and adding Qdrant plus an embedding model service.
