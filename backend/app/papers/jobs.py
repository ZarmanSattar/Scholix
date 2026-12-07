"""Background work for papers: a queue in the database and one worker.

There is no task package. Work is a row in the jobs table, and a single
worker thread, started and stopped with the application, runs one job at
a time. That single thread is also what keeps heavy work from overlapping.

A job always ends in a state a reader can act on. Stored messages are
plain sentences: never an address, a key or a stack trace.
"""
import threading
import time
import uuid
from collections.abc import Callable
from datetime import datetime, timezone

from sqlalchemy import select, update
from sqlalchemy.orm import Session

from app.db.models import Job, PaperFile, SavedPaper
from app.db.session import SessionLocal
from app.papers import grobid, passages, storage

PARSE = "parse"
SUMMARIZE = "summarize"

QUEUED = "queued"
RUNNING = "running"
COMPLETED = "completed"
FAILED = "failed"
CANCELLED = "cancelled"

# Error codes a reader may see.
NOT_SUPPORTED = "not_supported"
TIME_LIMIT = "time_limit"
INTERRUPTED = "interrupted"
INTERNAL = "internal_error"
FILE_MISSING = "file_missing"

MESSAGES = {
    NOT_SUPPORTED: "This kind of work is not available yet.",
    TIME_LIMIT: (
        "This paper took longer than the time limit. The PDF and anything "
        "already done have been kept."
    ),
    INTERRUPTED: (
        "The server restarted while this was running. Try it again."
    ),
    INTERNAL: "Something went wrong while working on this paper.",
    FILE_MISSING: "The stored PDF for this paper could not be found.",
}

# How long a job may take, by page count.
SHORT_PAPER_PAGES = 30
SHORT_LIMIT_SECONDS = 600.0
LONG_LIMIT_SECONDS = 1800.0

# How often the worker looks for new work. Well under a second, so a job
# queued by a request starts almost at once.
POLL_SECONDS = 0.2


def now() -> datetime:
    return datetime.now(tz=timezone.utc)


def time_limit_seconds(pages: int | None) -> float:
    """Ten minutes for a short paper, thirty for a long one."""
    if pages is None or pages <= SHORT_PAPER_PAGES:
        return SHORT_LIMIT_SECONDS
    return LONG_LIMIT_SECONDS


class JobError(Exception):
    """A clean failure, with a code and a sentence for the reader."""

    def __init__(self, code: str, retryable: bool, message: str | None = None):
        self.code = code
        self.retryable = retryable
        self.message = message or MESSAGES.get(code, MESSAGES[INTERNAL])
        super().__init__(self.message)


class TimeLimit(Exception):
    """The job ran out of its allowance."""


class Cancelled(Exception):
    """Someone asked for this job to stop."""


class Budget:
    """How long a job has left, and whether it has been cancelled."""

    def __init__(self, job_id: uuid.UUID, limit: float):
        self.job_id = job_id
        self.limit = limit
        self._deadline = time.monotonic() + limit

    def remaining(self) -> float:
        return self._deadline - time.monotonic()

    def expired(self) -> bool:
        return self.remaining() <= 0

    def check(self, db: Session) -> None:
        """A safe point: stop here if cancelled or out of time."""
        if self.expired():
            raise TimeLimit
        state = db.execute(
            select(Job.state).where(Job.id == self.job_id)
        ).scalar_one_or_none()
        if state is not None and state != RUNNING:
            # Cancelled from outside while this was running.
            raise Cancelled


# ------------------------------------------------------------- the registry

Handler = Callable[[Session, Job, Budget], None]
HANDLERS: dict[str, Handler] = {}


def register(kind: str, handler: Handler) -> None:
    HANDLERS[kind] = handler


# ---------------------------------------------------------------- the queue


def enqueue(
    db: Session,
    user_id: uuid.UUID,
    project_id: uuid.UUID,
    paper_id: uuid.UUID,
    kind: str,
    level: str | None = None,
) -> Job:
    """Put work on the queue. The row is committed before returning, so
    its status can be read straight away."""
    job = Job(
        user_id=user_id,
        project_id=project_id,
        paper_id=paper_id,
        kind=kind,
        level=level,
        state=QUEUED,
    )
    db.add(job)
    db.commit()
    db.refresh(job)
    return job


def active_job(db: Session, paper_id: uuid.UUID) -> Job | None:
    """A job for this paper that is queued or already running."""
    return db.execute(
        select(Job)
        .where(Job.paper_id == paper_id, Job.state.in_((QUEUED, RUNNING)))
        .order_by(Job.created_at)
        .limit(1)
    ).scalar_one_or_none()


def latest_job(db: Session, paper_id: uuid.UUID) -> Job | None:
    return db.execute(
        select(Job)
        .where(Job.paper_id == paper_id)
        .order_by(Job.created_at.desc(), Job.id.desc())
        .limit(1)
    ).scalar_one_or_none()


def recover_running(db: Session) -> int:
    """Anything left running when the server stopped can be tried again."""
    result = db.execute(
        update(Job)
        .where(Job.state == RUNNING)
        .values(
            state=FAILED,
            error_code=INTERRUPTED,
            error_message=MESSAGES[INTERRUPTED],
            retryable=True,
            finished_at=now(),
        )
    )
    db.commit()
    return int(result.rowcount or 0)


def claim_next(db: Session) -> Job | None:
    """Take the oldest queued job, if there is one."""
    candidate = db.execute(
        select(Job.id)
        .where(Job.state == QUEUED)
        .order_by(Job.created_at, Job.id)
        .limit(1)
        .with_for_update(skip_locked=True)
    ).scalar_one_or_none()
    if candidate is None:
        db.rollback()
        return None

    db.execute(
        update(Job)
        .where(Job.id == candidate, Job.state == QUEUED)
        .values(state=RUNNING, started_at=now(), attempts=Job.attempts + 1)
    )
    db.commit()
    return db.get(Job, candidate)


def _settle(
    db: Session,
    job_id: uuid.UUID,
    state: str,
    code: str | None = None,
    message: str | None = None,
    retryable: bool = False,
) -> None:
    """Finish a job, but only while it is still the running one."""
    db.execute(
        update(Job)
        .where(Job.id == job_id, Job.state == RUNNING)
        .values(
            state=state,
            error_code=code,
            error_message=message,
            retryable=retryable,
            finished_at=now(),
        )
    )
    db.commit()


def _mark_paper(db: Session, paper_id: uuid.UUID, state: str) -> None:
    db.execute(
        update(SavedPaper).where(SavedPaper.id == paper_id).values(status=state)
    )
    db.commit()


def _pages(db: Session, paper_id: uuid.UUID) -> int | None:
    return db.execute(
        select(PaperFile.pages).where(PaperFile.paper_id == paper_id)
    ).scalar_one_or_none()


# --------------------------------------------------------- the parse handler


def parse_handler(db: Session, job: Job, budget: Budget) -> None:
    """Read a stored PDF and turn it into passages.

    The paper is only marked ready once its passages are saved, so a
    half-finished parse never looks finished.
    """
    record = db.execute(
        select(PaperFile).where(PaperFile.paper_id == job.paper_id)
    ).scalar_one_or_none()
    if record is None:
        raise JobError(FILE_MISSING, retryable=False)

    data = storage.read_pdf(job.user_id, job.project_id, job.paper_id)
    if data is None:
        raise JobError(FILE_MISSING, retryable=False)

    # Already parsed by this parser, from this exact file: nothing to do.
    if (
        record.parser_version == grobid.PARSER_VERSION
        and passages.current(db, job.paper_id)
        and all(
            row.paper_hash == record.paper_hash
            for row in passages.current(db, job.paper_id)
        )
    ):
        _mark_paper(db, job.paper_id, "ready")
        return

    budget.check(db)

    try:
        sections = grobid.parse_pdf(
            data,
            timeout=max(
                min(budget.remaining(), grobid.DEFAULT_TIMEOUT_SECONDS), 1.0
            ),
        )
    except grobid.ParserError as error:
        if budget.expired():
            # The allowance ran out, which is the more useful reason.
            raise TimeLimit from None
        raise JobError(
            error.code, retryable=error.retryable, message=error.message
        ) from None

    budget.check(db)

    built = passages.build(sections)
    if not built:
        raise JobError(
            grobid.PARSER_UNREADABLE,
            retryable=False,
            message=grobid.MESSAGES[grobid.PARSER_UNREADABLE],
        )

    passages.save(db, job.paper_id, record.paper_hash, built)

    db.execute(
        update(PaperFile)
        .where(PaperFile.paper_id == job.paper_id)
        .values(parser_version=grobid.PARSER_VERSION)
    )
    db.commit()

    # Passages are stored, so now the paper is genuinely ready.
    _mark_paper(db, job.paper_id, "ready")


register(PARSE, parse_handler)


# ----------------------------------------------------- the summarize handler


def summarize_handler(db: Session, job: Job, budget: Budget) -> None:
    """Write one summary, under the same limits as a parse.

    The import is made here rather than at the top of the file so the two
    packages stay separable: papers knows nothing about summarizing until
    a summarize job actually runs.

    A failure leaves the PDF, the passages and any earlier summary exactly
    as they were: only the job row records what went wrong.
    """
    from app.summarize import summarizer

    try:
        summarizer.run(db, job, budget)
    except summarizer.SummaryError as error:
        raise JobError(
            error.code, retryable=error.retryable, message=error.message
        ) from None


register(SUMMARIZE, summarize_handler)


# --------------------------------------------------------------- the worker


def run_once() -> bool:
    """Take one job and see it through. Returns whether one was found."""
    with SessionLocal() as db:
        job = claim_next(db)
        if job is None:
            return False
        job_id = job.id
        kind = job.kind
        paper_id = job.paper_id
        limit = time_limit_seconds(_pages(db, paper_id))

    budget = Budget(job_id, limit)

    with SessionLocal() as db:
        job = db.get(Job, job_id)
        if job is None:
            return True

        handler = HANDLERS.get(kind)
        try:
            if handler is None:
                raise JobError(NOT_SUPPORTED, retryable=False)
            handler(db, job, budget)
        except Cancelled:
            db.rollback()
            # The state was already set by whoever cancelled it.
            db.execute(
                update(Job)
                .where(Job.id == job_id, Job.state == CANCELLED)
                .values(finished_at=now())
            )
            db.commit()
            if kind == PARSE:
                _mark_paper(db, paper_id, "failed")
        except TimeLimit:
            db.rollback()
            _settle(
                db, job_id, FAILED, TIME_LIMIT, MESSAGES[TIME_LIMIT], True
            )
            if kind == PARSE:
                _mark_paper(db, paper_id, "failed")
        except JobError as error:
            db.rollback()
            _settle(
                db, job_id, FAILED, error.code, error.message, error.retryable
            )
            if kind == PARSE:
                _mark_paper(db, paper_id, "failed")
        except Exception:
            # Never let one job bring the worker or the app down, and never
            # store the detail: it can carry addresses or worse.
            db.rollback()
            _settle(db, job_id, FAILED, INTERNAL, MESSAGES[INTERNAL], True)
            if kind == PARSE:
                _mark_paper(db, paper_id, "failed")
        else:
            _settle(db, job_id, COMPLETED)

    return True


_stop = threading.Event()
_worker: threading.Thread | None = None


def start_worker() -> None:
    """Begin running jobs, after clearing anything left mid-flight.

    A database that has not had the summarizer migration applied yet has
    no jobs table. That must not stop the application from starting, so
    the recovery pass is allowed to fail quietly and the loop simply
    finds nothing to do.
    """
    global _worker
    try:
        with SessionLocal() as db:
            recover_running(db)
    except Exception:
        pass

    if _worker is not None and _worker.is_alive():
        return

    _stop.clear()

    def loop() -> None:
        while not _stop.is_set():
            try:
                busy = run_once()
            except Exception:
                busy = False
            if not busy:
                _stop.wait(POLL_SECONDS)

    _worker = threading.Thread(
        target=loop, name="scholix-jobs", daemon=True
    )
    _worker.start()


def stop_worker(timeout: float = 5.0) -> None:
    global _worker
    _stop.set()
    if _worker is not None:
        _worker.join(timeout=timeout)
    _worker = None
