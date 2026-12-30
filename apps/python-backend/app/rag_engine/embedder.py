"""Turns texts into vectors with a small model that runs on this computer.

It uses onnxruntime, which chromadb needs anyway. The results equal those of
sentence-transformers, without PyTorch (hundreds of MB, and many seconds to load).
"""

from __future__ import annotations

import os
import threading

from app.core.config import settings

BATCH = 32
_model = None
_lock = threading.Lock()


def load_embedding_model():
    """(session, tokenizer). The first call ever downloads the model, about 130 MB."""
    global _model
    with _lock:
        if _model is None:
            import onnxruntime
            from huggingface_hub import hf_hub_download
            from tokenizers import Tokenizer

            cache = os.environ.get("EMBEDDING_CACHE") or None
            model, words = (hf_hub_download(settings.EMBEDDING_MODEL, name, cache_dir=cache)
                            for name in ("onnx/model.onnx", "tokenizer.json"))
            tokenizer = Tokenizer.from_file(words)
            tokenizer.enable_truncation(512)
            tokenizer.enable_padding()
            _model = onnxruntime.InferenceSession(model, providers=["CPUExecutionProvider"]), tokenizer
    return _model


def generate_embeddings(texts: list) -> list:
    import numpy as np

    session, tokenizer = load_embedding_model()
    vectors = []
    for start in range(0, len(texts), BATCH):
        encoded = tokenizer.encode_batch(texts[start:start + BATCH])
        output = session.run(None, {
            "input_ids": np.array([e.ids for e in encoded], dtype=np.int64),
            "attention_mask": np.array([e.attention_mask for e in encoded], dtype=np.int64),
            "token_type_ids": np.array([e.type_ids for e in encoded], dtype=np.int64),
        })[0][:, 0]
        vectors += (output / np.linalg.norm(output, axis=1, keepdims=True)).tolist()
    return vectors
