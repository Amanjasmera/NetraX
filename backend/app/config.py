import os
from pathlib import Path
from dotenv import load_dotenv

# Base directories
BASE_DIR = Path(__file__).resolve().parent.parent
for _env_candidate in (BASE_DIR.parent / ".env", BASE_DIR / ".env"):
    if _env_candidate.exists():
        load_dotenv(dotenv_path=_env_candidate, override=False)

UPLOAD_DIR = BASE_DIR / "uploads"
REPORT_DIR = BASE_DIR / "reports"
DATA_DIR = BASE_DIR / "data"
EXPORT_DIR = BASE_DIR / "exports"

# Ensure runtime directories exist
UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
REPORT_DIR.mkdir(parents=True, exist_ok=True)
DATA_DIR.mkdir(parents=True, exist_ok=True)
EXPORT_DIR.mkdir(parents=True, exist_ok=True)

# Database (resolved dynamically in app.database from DATABASE_URL or SQLite fallback)
DATABASE_URL = os.environ.get("DATABASE_URL") or f"sqlite:///{DATA_DIR / 'retinal_screening.db'}"

# Preprocessing & Image Quality Thresholds
IMAGE_SIZE = (512, 512)
IQA_BLUR_THRESHOLD = 80.0         # Laplacian variance below this flags motion/optical blur
IQA_MIN_LUMINANCE = 22.0          # Below this is severely underexposed
IQA_MAX_LUMINANCE = 230.0         # Above this is washed out / overexposed
IQA_MIN_CONTRAST = 18.0           # Minimum standard deviation of intensity

# Model & Provenance configuration
MODEL_BACKBONE = "EfficientNet-B0"
MODEL_WEIGHTS_PATH = DATA_DIR / "weights" / "efficientnet_b0_aptos.pth"
DEVICE = os.environ.get("DEVICE") or "cpu"  # Portable across low-cost clinic workstations

# AWS S3 Model Storage Configuration
S3_BUCKET_NAME = os.environ.get("S3_BUCKET_NAME") or os.environ.get("AWS_S3_BUCKET") or "netra-x"
AWS_S3_BUCKET = S3_BUCKET_NAME
AWS_REGION = os.environ.get("AWS_REGION") or "ap-southeast-2"
S3_MODEL_KEY = os.environ.get("S3_MODEL_KEY") or "best_model.pth"

# Triage & ICDR severity levels
ICDR_CLASSES = {
    0: {"name": "No DR", "hindi": "कोई डायबिटिक रेटिनोपैथी नहीं", "urgency": "ROUTINE", "risk": "Low"},
    1: {"name": "Mild NPDR", "hindi": "हल्का गैर-प्रोलिफेरेटिव डीआर", "urgency": "ROUTINE", "risk": "Mild"},
    2: {"name": "Moderate NPDR", "hindi": "मध्यम गैर-प्रोलिफेरेटिव डीआर", "urgency": "NON_URGENT", "risk": "Moderate"},
    3: {"name": "Severe NPDR", "hindi": "गंभीर गैर-प्रोलिफेरेटिव डीआर", "urgency": "URGENT", "risk": "High"},
    4: {"name": "Proliferative DR", "hindi": "प्रोलिफेरेटिव डायबिटिक रेटिनोपैथी (उच्च जोखिम)", "urgency": "URGENT", "risk": "Critical"}
}
