"""Where an uploaded PDF is kept.

The name the browser sent is never used: the file is stored under the
paper's own id, inside a folder for its owner and project. Writes are
atomic, so a half-written file is never visible, and deletes never reach
outside the configured root.
"""
import os
import shutil
import tempfile
import uuid
from pathlib import Path

from app.core.config import settings

# Read at call time, so a test can point it somewhere temporary.
PAPER_ROOT_SETTING = "paper_root"


def paper_root() -> Path:
    return Path(getattr(settings, PAPER_ROOT_SETTING))


def user_folder(user_id: uuid.UUID | str) -> Path:
    return paper_root() / "users" / str(user_id)


def project_folder(
    user_id: uuid.UUID | str, project_id: uuid.UUID | str
) -> Path:
    return user_folder(user_id) / "projects" / str(project_id) / "papers"


def paper_path(
    user_id: uuid.UUID | str,
    project_id: uuid.UUID | str,
    paper_id: uuid.UUID | str,
) -> Path:
    """The one place this paper's PDF lives.

    The client's file name is ignored entirely, so it cannot steer the
    path or leave a surprising name on disk.
    """
    return project_folder(user_id, project_id) / f"{paper_id}.pdf"


def _inside_root(path: Path) -> bool:
    """Whether a path really sits under the configured root."""
    try:
        root = paper_root().resolve()
    except OSError:
        return False
    try:
        path.resolve().relative_to(root)
    except (ValueError, OSError):
        return False
    return True


def write_pdf(
    user_id: uuid.UUID | str,
    project_id: uuid.UUID | str,
    paper_id: uuid.UUID | str,
    data: bytes,
) -> Path:
    """Store the bytes, replacing any earlier file in one step."""
    target = paper_path(user_id, project_id, paper_id)
    target.parent.mkdir(parents=True, exist_ok=True)

    handle, temporary = tempfile.mkstemp(
        dir=target.parent, suffix=".pdf.part"
    )
    temporary_path = Path(temporary)
    try:
        with os.fdopen(handle, "wb") as sink:
            sink.write(data)
            sink.flush()
            os.fsync(sink.fileno())
        os.replace(temporary_path, target)
    except BaseException:
        temporary_path.unlink(missing_ok=True)
        raise
    return target


def read_pdf(
    user_id: uuid.UUID | str,
    project_id: uuid.UUID | str,
    paper_id: uuid.UUID | str,
) -> bytes | None:
    path = paper_path(user_id, project_id, paper_id)
    if not path.is_file():
        return None
    return path.read_bytes()


def delete_pdf(
    user_id: uuid.UUID | str,
    project_id: uuid.UUID | str,
    paper_id: uuid.UUID | str,
) -> bool:
    """Remove one paper's file. Returns whether anything was there."""
    path = paper_path(user_id, project_id, paper_id)
    if not _inside_root(path):
        return False
    if not path.is_file():
        return False
    path.unlink(missing_ok=True)
    return True


def delete_project_folder(
    user_id: uuid.UUID | str, project_id: uuid.UUID | str
) -> None:
    """Remove everything stored for one project, when it is deleted."""
    folder = user_folder(user_id) / "projects" / str(project_id)
    if not _inside_root(folder):
        return
    if folder.exists():
        shutil.rmtree(folder, ignore_errors=False)


def delete_user_folder(user_id: uuid.UUID | str) -> None:
    """Remove everything stored for one user, for account deletion."""
    folder = user_folder(user_id)
    if not _inside_root(folder):
        return
    if folder.exists():
        shutil.rmtree(folder, ignore_errors=False)
