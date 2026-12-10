import os
import sys
from pathlib import Path
import uvicorn

# Enforce single-thread BLAS/OpenMP and glibc arena trimming before scientific imports
os.environ.setdefault("OMP_NUM_THREADS", "1")
os.environ.setdefault("OPENBLAS_NUM_THREADS", "1")
os.environ.setdefault("MKL_NUM_THREADS", "1")
os.environ.setdefault("NUMEXPR_NUM_THREADS", "1")
os.environ.setdefault("MALLOC_TRIM_THRESHOLD_", "65536")

# Ensure backend directory is on Python path
ROOT_DIR = Path(__file__).resolve().parent
BACKEND_DIR = ROOT_DIR / "backend"
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

if __name__ == "__main__":
    port = int(os.environ.get("PORT", 8000))
    host = os.environ.get("HOST", "0.0.0.0")
    print(f"Starting RetinaVision-AI on {host}:{port} (workers=1, limit_concurrency=4)")
    uvicorn.run(
        "app.main:app",
        host=host,
        port=port,
        workers=1,
        limit_concurrency=4,
        reload=False,
    )
