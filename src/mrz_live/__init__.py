"""Live camera MRZ scanner: strict reading, uncertain letters are flagged instead of guessed."""
from .fields import MrzError, parse, turkish_id_valid
from .reader import Reader, read

__version__ = "0.1.0"
__all__ = ["MrzError", "Reader", "parse", "read", "turkish_id_valid"]
