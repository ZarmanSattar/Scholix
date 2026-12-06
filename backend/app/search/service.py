"""Running one search across the enabled sources.

Nothing here keeps a search history: the cache is short-lived, keyed by
user, and cleared when an account is deleted. No query, filter, address or
key is ever logged.
"""
import math
import threading
import time
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
from concurrent.futures import TimeoutError as FutureTimeout
from dataclasses import dataclass, field, replace

from app.ai import decompose
from app.core.config import settings
from app.search import http, sources
from app.search.filters import SearchFilters
from app.search.merge import merge_records
from app.search.models import (
    SOURCE_ORDER,
    DecompositionReport,
    HiddenReport,
    Record,
    SearchResponse,
    SourceReport,
)
from app.search.screening import screen

# Read at call time, so they can be adjusted without reloading the module.
DEADLINE_SECONDS = 9.0
CACHE_TTL_SECONDS = 600
CACHE_MAX_ENTRIES = 200
RESULTS_PER_SOURCE = 20
# Filters hide papers after the reply arrives, so ask for more to begin with.
RESULTS_PER_SOURCE_FILTERED = 50
RETRY_DELAY_SECONDS = 0.5
COOLDOWN_BASE_SECONDS = 5.0
COOLDOWN_MAX_SECONDS = 300.0
MIN_INTERVAL_SECONDS = {
    "semantic_scholar": 1.1,
    "openalex": 0.1,
    "arxiv": 3.0,
    "crossref": 1.0,
}

RETRY_AFTER_CAP_SECONDS = 3600.0

# Used only for cache age and cooldowns. The overall deadline and the
# spacing between requests use time.monotonic directly.
clock = time.monotonic

MESSAGES = {
    "rate_limited": "This source is limiting requests. Please try again shortly.",
    "busy": "This source was busy. Please try again shortly.",
    "timeout": "This source did not answer in time.",
    "error": "This source could not be read.",
}

# Room for one search's whole fan-out at once: four sources for the
# original query, one decomposition, and up to three related queries for
# each of the two sources that take them. No task here waits on another,
# so a full pool only ever delays work, never deadlocks it.
_pool = ThreadPoolExecutor(max_workers=16, thread_name_prefix="scholix-search")

# Only these two sources are given the model's related queries.
SUBQUERY_SOURCES: tuple[str, ...] = ("openalex", "crossref")

# Keyed by user, source, query, result limit and the filter values that
# were actually sent, so changing a filter this source cannot apply still
# reuses the reply.
_cache: "OrderedDict[tuple[str, str, str, int, str], tuple[float, list[Record], int]]"
_cache = OrderedDict()
_cache_lock = threading.Lock()

_cooldowns: dict[str, tuple[int, float]] = {}
_cooldown_lock = threading.Lock()

# One request at a time per source, spaced out across every user.
_source_locks = {name: threading.Lock() for name in SOURCE_ORDER}
_last_sent: dict[str, float] = {}


@dataclass
class _Outcome:
    status: str
    records: list[Record] = field(default_factory=list)
    count: int = 0
    cached: bool = False
    retry_after: int | None = None
    message: str | None = None
    filtered: tuple[str, ...] = ()


# -------------------------------------------------------------------- state


def reset_state() -> None:
    """Forget the cache, every cooldown and the request spacing."""
    with _cache_lock:
        _cache.clear()
    with _cooldown_lock:
        _cooldowns.clear()
    _last_sent.clear()
    decompose.reset_state()


def clear_user(user_key: str) -> None:
    """Drop one user's cached replies, for account deletion."""
    with _cache_lock:
        for key in [key for key in _cache if key[0] == user_key]:
            del _cache[key]
    # Their remembered related queries go too.
    decompose.clear_user(user_key)


def _cache_key(
    user_key: str, source: str, query: str, limit: int, signature: str
) -> tuple[str, str, str, int, str]:
    return (user_key, source, query.casefold(), limit, signature)


def _cache_get(
    user_key: str, source: str, query: str, limit: int, signature: str
):
    key = _cache_key(user_key, source, query, limit, signature)
    with _cache_lock:
        entry = _cache.get(key)
        if entry is None:
            return None
        stored_at, records, count = entry
        if clock() - stored_at >= CACHE_TTL_SECONDS:
            del _cache[key]
            return None
        _cache.move_to_end(key)
        return list(records), count


def _cache_put(
    user_key: str,
    source: str,
    query: str,
    limit: int,
    signature: str,
    records: list[Record],
    count: int,
) -> None:
    key = _cache_key(user_key, source, query, limit, signature)
    with _cache_lock:
        _cache[key] = (clock(), list(records), count)
        _cache.move_to_end(key)
        while len(_cache) > CACHE_MAX_ENTRIES:
            _cache.popitem(last=False)


def _cooldown_remaining(source: str) -> float:
    with _cooldown_lock:
        entry = _cooldowns.get(source)
        if entry is None:
            return 0.0
        return max(0.0, entry[1] - clock())


def _note_refusal(source: str, retry_after: float | None) -> float:
    """Record a refusal and return how long to rest."""
    with _cooldown_lock:
        strikes = _cooldowns.get(source, (0, 0.0))[0] + 1
        pause = min(
            COOLDOWN_BASE_SECONDS * (2 ** (strikes - 1)), COOLDOWN_MAX_SECONDS
        )
        if retry_after is not None:
            pause = max(pause, min(retry_after, RETRY_AFTER_CAP_SECONDS))
        _cooldowns[source] = (strikes, clock() + pause)
        return pause


def _note_success(source: str) -> None:
    with _cooldown_lock:
        _cooldowns.pop(source, None)


# ------------------------------------------------------------------- timing


def _claim_slot(source: str, deadline: float) -> bool:
    """Take this source's turn, waiting for its minimum spacing.

    Returns False when the turn cannot come before the deadline, in which
    case no lock is held and nothing should be sent.
    """
    lock = _source_locks.get(source)
    if lock is None:
        return True

    remaining = deadline - time.monotonic()
    if remaining <= 0:
        return False
    if not lock.acquire(timeout=remaining):
        return False

    interval = MIN_INTERVAL_SECONDS.get(source) or 0.0
    last = _last_sent.get(source)
    if last is not None and interval > 0:
        ready = last + interval
        if ready > deadline:
            lock.release()
            return False
        wait = ready - time.monotonic()
        if wait > 0:
            time.sleep(wait)

    _last_sent[source] = time.monotonic()
    return True


def _release_slot(source: str) -> None:
    lock = _source_locks.get(source)
    if lock is not None:
        lock.release()


def _can_retry(deadline: float) -> bool:
    delay = RETRY_DELAY_SECONDS
    if deadline - time.monotonic() <= delay:
        return False
    if delay > 0:
        time.sleep(delay)
    return True


def _retry_after_seconds(response) -> float | None:
    raw = response.headers.get("retry-after")
    if raw is None:
        return None
    try:
        return float(str(raw).strip())
    except (TypeError, ValueError):
        return None


# ------------------------------------------------------------------ one source


def _run_source(
    user_key: str,
    query: str,
    source: str,
    deadline: float,
    limit: int,
    filters: SearchFilters,
) -> _Outcome:
    built = sources.build_request(source, query, limit, filters)
    if built is None:
        # Nothing searchable for this source, so no request is sent.
        return _Outcome("ok")

    applied = built.filtered

    cached = _cache_get(user_key, source, query, limit, built.signature)
    if cached is not None:
        records, count = cached
        return _Outcome("ok", records, count, cached=True, filtered=applied)

    resting = _cooldown_remaining(source)
    if resting > 0:
        return _Outcome(
            "rate_limited",
            retry_after=math.ceil(resting),
            message=MESSAGES["rate_limited"],
            filtered=applied,
        )

    attempt = 0
    while True:
        if not _claim_slot(source, deadline):
            return _Outcome(
                "rate_limited", message=MESSAGES["busy"], filtered=applied
            )

        try:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                return _Outcome(
                    "timeout", message=MESSAGES["timeout"], filtered=applied
                )
            try:
                response = http.fetch(
                    built.url, built.headers, min(remaining, DEADLINE_SECONDS)
                )
            except TimeoutError:
                return _Outcome(
                    "timeout", message=MESSAGES["timeout"], filtered=applied
                )
            except OSError:
                response = None
        finally:
            _release_slot(source)

        if response is None:
            if attempt == 0 and _can_retry(deadline):
                attempt = 1
                continue
            return _Outcome(
                "error", message=MESSAGES["error"], filtered=applied
            )

        retry_after = _retry_after_seconds(response)

        if response.status == 429 or (
            response.status == 503 and retry_after is not None
        ):
            pause = _note_refusal(source, retry_after)
            return _Outcome(
                "rate_limited",
                retry_after=math.ceil(pause),
                message=MESSAGES["rate_limited"],
                filtered=applied,
            )

        if response.status >= 500:
            if attempt == 0 and _can_retry(deadline):
                attempt = 1
                continue
            return _Outcome(
                "error", message=MESSAGES["error"], filtered=applied
            )

        if response.status != 200:
            return _Outcome(
                "error", message=MESSAGES["error"], filtered=applied
            )

        try:
            records = sources.parse_reply(source, response.body)
        except Exception:
            # Never pass the reason on: it can quote the reply or the URL.
            return _Outcome(
                "error", message=MESSAGES["error"], filtered=applied
            )

        _note_success(source)
        _cache_put(
            user_key,
            source,
            query,
            limit,
            built.signature,
            records,
            len(records),
        )
        return _Outcome("ok", records, len(records), filtered=applied)


# ------------------------------------------------------------------ one search


def _run_subquery(
    user_key: str,
    text: str,
    source: str,
    deadline: float,
    limit: int,
    filters: SearchFilters,
) -> list[Record]:
    """Records for one related query. A failure simply yields none."""
    try:
        outcome = _run_source(user_key, text, source, deadline, limit, filters)
    except Exception:
        return []
    return outcome.records if outcome.status == "ok" else []


def run_search(
    user_key: str,
    query: str,
    enabled,
    filters: SearchFilters | None = None,
    decompose_query: bool = False,
) -> SearchResponse:
    """Search every enabled source at once and merge what comes back.

    The original query goes to all of them straight away. When asked, the
    local model is given a small budget, in parallel, to suggest related
    queries for the two sources that take them.
    """
    narrowing = filters or SearchFilters()
    active = narrowing.active
    limit = RESULTS_PER_SOURCE_FILTERED if active else RESULTS_PER_SOURCE

    deadline = time.monotonic() + DEADLINE_SECONDS
    wanted = set(enabled or ())
    order = [name for name in SOURCE_ORDER if name in wanted]

    # The original query starts immediately, before anything else.
    futures = {
        name: _pool.submit(
            _run_source, user_key, query, name, deadline, limit, narrowing
        )
        for name in order
    }

    # Only worth asking the model when there is somewhere to send the
    # answers.
    targets = [name for name in SUBQUERY_SOURCES if name in wanted]
    thinking = None
    if decompose_query and targets:
        thinking = _pool.submit(decompose.propose, user_key, query)

    reports: list[SourceReport] = []
    records_by_source: dict[str, list[Record]] = {}
    seen_ids: dict[str, set[str]] = {}
    limited: set[str] = set()

    for name in order:
        remaining = deadline - time.monotonic()
        try:
            outcome = futures[name].result(timeout=max(remaining, 0.0))
        except FutureTimeout:
            # A straggler never holds up the rest of the search.
            outcome = _Outcome("timeout", message=MESSAGES["timeout"])
        except Exception:
            outcome = _Outcome("error", message=MESSAGES["error"])

        if outcome.status == "ok":
            records_by_source[name] = list(outcome.records)
            seen_ids[name] = {record.source_id for record in outcome.records}
        if outcome.status == "rate_limited":
            limited.add(name)

        reports.append(
            SourceReport(
                source=name,
                status=outcome.status,
                result_count=outcome.count,
                cached=outcome.cached,
                retry_after_seconds=outcome.retry_after,
                message=outcome.message,
                filtered_at_source=list(outcome.filtered),
            )
        )

    thought = DecompositionReport(
        status="off" if not decompose_query else "not_needed",
        model=settings.qwen_model,
    )

    if thinking is not None:
        remaining = deadline - time.monotonic()
        try:
            subqueries, reason, seconds = thinking.result(
                timeout=max(remaining, 0.0)
            )
        except FutureTimeout:
            subqueries, reason, seconds = [], decompose.TOO_SLOW, remaining
        except Exception:
            subqueries, reason, seconds = [], decompose.UNAVAILABLE, 0.0

        thought.seconds = round(max(seconds, 0.0), 3)
        thought.subqueries = list(subqueries)

        if not subqueries:
            thought.status = (
                "not_needed" if reason == decompose.NO_SUBQUERIES else "reduced"
            )
            thought.reason = reason
        else:
            # A source resting under a rate limit is left alone.
            sendable = [name for name in targets if name not in limited]
            extra = [
                (
                    name,
                    _pool.submit(
                        _run_subquery, user_key, text, name, deadline, limit,
                        narrowing,
                    ),
                )
                for name in sendable
                for text in subqueries
            ]

            for name, future in extra:
                left = deadline - time.monotonic()
                try:
                    found = future.result(timeout=max(left, 0.0))
                except Exception:
                    # Never turns a working source into a failed one.
                    found = []
                # A source that could not answer the original query keeps
                # its own report; related records are not folded into it.
                if not found or name not in records_by_source:
                    continue

                known = seen_ids.setdefault(name, set())
                bucket = records_by_source[name]
                for record in found:
                    if record.source_id in known:
                        continue
                    known.add(record.source_id)
                    # Records may be shared with the reply cache, so give
                    # this search its own copy rather than renumbering
                    # someone else's. Related records come last.
                    bucket.append(replace(record, position=len(bucket)))

            if sendable:
                thought.status = "used"
                thought.sent_to = sendable
                for entry in reports:
                    if entry.source in records_by_source:
                        entry.result_count = len(records_by_source[entry.source])
            else:
                # Every source that takes them was resting.
                thought.status = "reduced"
                thought.reason = decompose.BUSY

    merged = merge_records(records_by_source)
    kept, hidden = screen(merged, narrowing)

    return SearchResponse(
        query=query,
        ranking="interim",
        partial=any(report.status != "ok" for report in reports),
        sources=reports,
        results=kept,
        filters_active=active,
        hidden=hidden if active else HiddenReport(total=0, reasons=[]),
        decomposition=thought,
    )
