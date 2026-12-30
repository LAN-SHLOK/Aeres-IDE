import os
import tempfile

os.environ["AERES_DATA_DIR"] = tempfile.mkdtemp(prefix="aeres-tests-")  # before the app is imported

