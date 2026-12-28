# Backup, Recovery and Security SLA

Document ID: OPS-SLA-2026
Category: Infrastructure and Security Policy
Effective Date: January 1, 2026

## Recovery Objectives

- **RPO (Recovery Point Objective):** Maximum **15 minutes** of data loss for primary databases.
- **RTO (Recovery Time Objective):** Full service restoration within **1 hour** of a confirmed severity-1 outage.
- Backup schedule: Continuous WAL archiving plus encrypted daily snapshots retained for **35 days**.

## Vector Database Failover

- Primary vector index: Qdrant Cloud cluster (HNSW cosine distance, dim 3072).
- Automatic fallback tier 1: Local persistent Qdrant storage at `backend/vector_store_cache/local_qdrant`.
- Automatic fallback tier 2: `InMemoryVectorStoreService` if local disk storage is locked.

## Security Controls

- Data at rest: **AES-256** encryption for snapshots and stored documents.
- Data in transit: **TLS 1.3** for all external API and database traffic.
- Access isolation: Every private document query enforces `user_id` ownership prefiltering; cross-tenant chunks are never returned.
- API authentication: Bearer token required on all backend `/documents/*` and `/mcp/` endpoints.

## Incident Escalation SLA

- Severity 1 (service down): Acknowledge in **15 minutes**, status updates every **30 minutes**.
- Severity 2 (degraded feature): Acknowledge in **1 hour**, resolution target **8 hours**.
- On-call escalation: ops-oncall@mcppro-demo.local
