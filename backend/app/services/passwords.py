from secrets import token_urlsafe

from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError

hasher = PasswordHasher()
dummy_hash = hasher.hash(token_urlsafe(32))


def hash_password(password: str) -> str:
    return hasher.hash(password)


def verify_password(password: str, password_hash: str | None) -> bool:
    candidate = password if len(password) <= 1024 else ""
    try:
        valid = hasher.verify(password_hash or dummy_hash, candidate)
    except (InvalidHashError, VerificationError):
        return False
    return bool(password_hash and candidate and valid)
