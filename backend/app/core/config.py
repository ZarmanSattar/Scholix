from pathlib import Path

from pydantic import SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict

# config.py -> core -> app -> backend -> project root
PROJECT_ROOT = Path(__file__).resolve().parents[3]


class Settings(BaseSettings):
    """Application settings, with local development defaults.

    Values are overridden by environment variables, then by the .env file
    in the project root. Unknown keys in the environment or .env are ignored.
    """

    model_config = SettingsConfigDict(
        env_file=PROJECT_ROOT / ".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    database_url: str = "postgresql+psycopg://scholix:scholix_local_dev@127.0.0.1:5432/scholix"
    redis_url: str = "redis://127.0.0.1:6379/0"
    qdrant_url: str = "http://127.0.0.1:6333"

    clerk_publishable_key: str = ""
    clerk_secret_key: SecretStr = SecretStr("")
    clerk_issuer: str = ""

    openalex_api_key: SecretStr = SecretStr("")
    semantic_scholar_api_key: SecretStr = SecretStr("")

    # Local models only. The SRS default is the 7B instruct build; a
    # smaller one can be put in QWEN_MODEL for a modest machine.
    ollama_url: str = "http://127.0.0.1:11434"
    qwen_model: str = "qwen2.5:7b-instruct-q4_K_M"
    qwen_num_ctx: int = 8192
    embed_model: str = "bge-m3"
    decompose_budget_seconds: float = 2.0
    embed_text_chars: int = 300

    # ------------------------------------------------ Module 4: summarizer

    # GROBID runs on this computer, started on demand with the "parse"
    # compose profile.
    grobid_url: str = "http://127.0.0.1:8070"

    # Where uploaded PDFs live, outside the database.
    paper_root: Path = PROJECT_ROOT / "backend" / "var" / "papers"

    # "local" keeps everything on this computer. "groq" is a manual,
    # clearly labelled backup and is never chosen automatically.
    summary_provider: str = "local"
    groq_api_key: SecretStr = SecretStr("")
    # No default on purpose: the backup refuses to run unless a model is
    # named explicitly.
    groq_model: str = ""
    # How many tokens the backup may send in any sixty seconds. The
    # default is well inside a free key's allowance; a paid key can raise
    # it. Zero turns the pacing off.
    groq_tokens_per_minute: int = 6000

    max_pdf_mb: int = 50
    max_pdf_pages: int = 100


settings = Settings()
