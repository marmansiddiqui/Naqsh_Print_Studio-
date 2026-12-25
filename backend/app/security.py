"""Security primitives for public anonymous sessions, rate limiting, and concurrency control.

- Issues short-lived, unguessable HMAC-signed anonymous session tokens.
- Stores only SHA-256 digests of tokens inside artifact metadata (never raw tokens).
- Provides thread-safe sliding-window rate limiting and bounded CV job concurrency.
- Never logs raw tokens, client IPs, image contents, or filenames.
"""

from __future__ import annotations

import asyncio
import hashlib
import hmac
import re
import secrets
import threading
import time
from collections import deque
from dataclasses import dataclass
from datetime import UTC, datetime

from fastapi import Request

SESSION_HEADER = "X-Session-Token"
_TOKEN_PATTERN = re.compile(r"^([a-f0-9]{32})\.(\d{10,12})\.([a-f0-9]{64})$")


class SessionAuthError(Exception):
    """Raised when a session token is missing, malformed, or expired."""

    def __init__(self, message: str) -> None:
        super().__init__(message)
        self.message = message


@dataclass(frozen=True)
class IssuedSession:
    token: str
    session_hash: str
    expires_at_epoch: int
    expires_at_utc: str
    ttl_seconds: int


class SessionManager:
    """Stateless HMAC-SHA256 anonymous session token issuer & verifier."""

    def __init__(self, secret: str | None, ttl_seconds: int = 3600) -> None:
        raw_secret = secret.strip() if secret else ""
        # Enforce a high-entropy key; fall back to CSPRNG key when unset (single-instance safe).
        self._key = (
            raw_secret.encode("utf-8") if len(raw_secret) >= 32 else secrets.token_bytes(32)
        )
        self.ttl_seconds = max(60, min(86400, int(ttl_seconds)))

    def _sign(self, nonce: str, expires_epoch: int) -> str:
        payload = f"{nonce}.{expires_epoch}".encode("ascii")
        return hmac.new(self._key, payload, hashlib.sha256).hexdigest()

    @staticmethod
    def hash_token(token: str) -> str:
        return hashlib.sha256(token.encode("utf-8")).hexdigest()

    def issue_session(self) -> IssuedSession:
        nonce = secrets.token_hex(16)
        expires_epoch = int(time.time()) + self.ttl_seconds
        signature = self._sign(nonce, expires_epoch)
        token = f"{nonce}.{expires_epoch}.{signature}"
        return IssuedSession(
            token=token,
            session_hash=self.hash_token(token),
            expires_at_epoch=expires_epoch,
            expires_at_utc=datetime.fromtimestamp(expires_epoch, tz=UTC).isoformat(),
            ttl_seconds=self.ttl_seconds,
        )

    def verify_header(self, token: str | None) -> str:
        """Validate X-Session-Token and return its SHA-256 owner hash."""
        if not token:
            raise SessionAuthError("Session token is required. Refresh the page to start a session.")
        candidate = token.strip()
        match = _TOKEN_PATTERN.fullmatch(candidate)
        if not match:
            raise SessionAuthError("Invalid session token. Refresh the page to start a new session.")

        nonce, exp_str, provided_sig = match.groups()
        try:
            expires_epoch = int(exp_str)
        except ValueError as exc:
            raise SessionAuthError("Invalid session expiration.") from exc

        expected_sig = self._sign(nonce, expires_epoch)
        if not hmac.compare_digest(provided_sig, expected_sig):
            raise SessionAuthError("Invalid session token. Refresh the page to start a new session.")

        if time.time() >= expires_epoch:
            raise SessionAuthError(
                "Your temporary session has expired. Please start a new session and re-upload your image."
            )

        return self.hash_token(candidate)


def get_client_key(request: Request, trust_proxy_headers: bool) -> str:
    """Derive a privacy-preserving hashed rate-limit bucket key from the request client."""
    raw_ip = "unknown"
    if trust_proxy_headers:
        forwarded = request.headers.get("x-forwarded-for", "")
        if forwarded:
            # First hop is the original client on standard proxies (Render / Cloud Run).
            first_hop = forwarded.split(",", 1)[0].strip()
            if first_hop:
                raw_ip = first_hop
    if raw_ip == "unknown" and request.client and request.client.host:
        raw_ip = request.client.host
    return hashlib.sha256(raw_ip.encode("utf-8")).hexdigest()[:24]


class RateLimiter:
    """Thread-safe in-memory sliding-window rate limiter with automatic stale key eviction."""

    def __init__(self, window_seconds: int = 60, max_keys: int = 10_000) -> None:
        self.window_seconds = window_seconds
        self.max_keys = max_keys
        self._lock = threading.Lock()
        self._buckets: dict[tuple[str, str], deque[float]] = {}
        self._last_sweep = time.monotonic()

    def _evict_stale(self, now: float) -> None:
        if now - self._last_sweep < self.window_seconds and len(self._buckets) < self.max_keys:
            return
        cutoff = now - self.window_seconds
        stale_keys = [
            key
            for key, timestamps in self._buckets.items()
            if not timestamps or timestamps[-1] <= cutoff
        ]
        for key in stale_keys:
            self._buckets.pop(key, None)
        # Hard cap safeguard against flood of unique source IPs.
        while len(self._buckets) >= self.max_keys:
            oldest_key = next(iter(self._buckets))
            self._buckets.pop(oldest_key, None)
        self._last_sweep = now

    def check(self, bucket: str, client_key: str, limit: int) -> tuple[bool, int]:
        """Return (allowed, retry_after_seconds)."""
        if limit <= 0:
            return True, 0
        now = time.monotonic()
        cutoff = now - self.window_seconds
        composite = (bucket, client_key)

        with self._lock:
            self._evict_stale(now)
            timestamps = self._buckets.get(composite)
            if timestamps is None:
                timestamps = deque()
                self._buckets[composite] = timestamps
            while timestamps and timestamps[0] <= cutoff:
                timestamps.popleft()
            if len(timestamps) >= limit:
                retry_after = max(1, int(self.window_seconds - (now - timestamps[0])) + 1)
                return False, retry_after
            timestamps.append(now)
            return True, 0


class ProcessingLimiter:
    """Async concurrency gate for CPU/memory-heavy OpenCV and Pillow jobs."""

    def __init__(self, max_concurrent: int = 2, wait_timeout_seconds: float = 10.0) -> None:
        self.max_concurrent = max(1, int(max_concurrent))
        self.wait_timeout_seconds = max(0.5, float(wait_timeout_seconds))
        self._semaphore: asyncio.Semaphore | None = None

    def _get_semaphore(self) -> asyncio.Semaphore:
        # Lazily bind to the active event loop so TestClient/lifespan always share one loop.
        if self._semaphore is None:
            self._semaphore = asyncio.Semaphore(self.max_concurrent)
        return self._semaphore

    async def acquire(self) -> bool:
        sem = self._get_semaphore()
        try:
            await asyncio.wait_for(sem.acquire(), timeout=self.wait_timeout_seconds)
            return True
        except TimeoutError:
            return False

    def release(self) -> None:
        if self._semaphore is not None:
            self._semaphore.release()
