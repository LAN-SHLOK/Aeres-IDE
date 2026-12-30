from pydantic_settings import BaseSettings, SettingsConfigDict
from typing import Optional
import os
import sys
import platformdirs
from dotenv import load_dotenv

if getattr(sys, 'frozen', False):
    # If running as Pyinstaller bundle
    base_dir = sys._MEIPASS
else:
    # Otherwise, it's in the python-backend root
    base_dir = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

# The bundled or root .env (may be empty or contain defaults)
project_env_path = os.path.join(base_dir, ".env")

# The user-specific config .env file for BYOK
# AERES_DATA_DIR keeps tests away from the real settings and data
_other_dir = os.environ.get("AERES_DATA_DIR")
user_config_dir = _other_dir or platformdirs.user_config_dir("AeresIDE", "Aeres")
os.makedirs(user_config_dir, exist_ok=True)
user_env_path = os.path.join(user_config_dir, "config.env")

user_data_dir = _other_dir or platformdirs.user_data_dir("AeresIDE", "Aeres")
os.makedirs(user_data_dir, exist_ok=True)

# Force local user .env to override project .env and system env
load_dotenv(dotenv_path=project_env_path, override=False)
load_dotenv(dotenv_path=user_env_path, override=True)


class Settings(BaseSettings):
    GROQ_API_KEY: str = ""
    CHROMA_DB_PATH: str = os.path.join(user_data_dir, "chroma_db")
    EMBEDDING_MODEL: str = "BAAI/bge-small-en-v1.5"
    GROQ_MODEL: str = "openai/gpt-oss-120b"
    GROQ_CHAT_MODEL: str = "openai/gpt-oss-120b"
    GROQ_FAST_MODEL: str = "openai/gpt-oss-20b"
    GROQ_VISION_MODEL: str = "qwen/qwen3.8-27b"

    model_config = SettingsConfigDict(env_file=user_env_path, extra="ignore")

settings = Settings()

# Models that Groq shut down, in case an old settings file still names one
_RETIRED_MODELS = {
    "llama-3.1-8b-instant": "openai/gpt-oss-20b",
    "llama-3.3-70b-versatile": "openai/gpt-oss-120b",
    "llama-3.2-11b-vision-preview": "qwen/qwen3.8-27b",
    "llama-3.2-90b-vision-preview": "qwen/qwen3.8-27b",
}
for _name in ("GROQ_MODEL", "GROQ_CHAT_MODEL", "GROQ_FAST_MODEL", "GROQ_VISION_MODEL"):
    _model = getattr(settings, _name)
    setattr(settings, _name, _RETIRED_MODELS.get(_model, _model))
