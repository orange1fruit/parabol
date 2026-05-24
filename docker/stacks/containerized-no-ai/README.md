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

## Kubernetes mapping

- `web` maps to a Deployment and Service.
- `predeploy` maps to a Job run before rollout.
- PostgreSQL and Valkey should be external managed services or dedicated StatefulSets.
- AI can be added later by enabling real `AI_EMBEDDING_MODELS`, running an `embedder` Deployment, and adding Qdrant plus an embedding model service.
