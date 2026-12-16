-- Enable pgvector for semantic memory similarity search (vector embeddings and cosine/HNSW indexing)
CREATE EXTENSION IF NOT EXISTS vector;

-- Enable pgcrypto for cryptographic helpers and gen_random_uuid() primary keys
CREATE EXTENSION IF NOT EXISTS pgcrypto;
