"""One-run check for FR-3.4 (account deletion).

Safe to run: it creates its own temporary database and temporary file folder,
and never contacts Clerk. Your real accounts and data are not touched.
"""
import sys
import tempfile
import urllib.error
import urllib.request
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND))

from alembic import command
from alembic.config import Config
from pydantic import SecretStr, ValidationError
from sqlalchemy import create_engine, func, select, text
from sqlalchemy.engine import make_url

from app.core.config import settings

# Point the application at a throwaway database before anything else loads.
REAL_URL = settings.database_url
TEMP_DB = "scholix_check_" + uuid.uuid4().hex[:12]
admin = create_engine(REAL_URL, isolation_level="AUTOCOMMIT")
with admin.connect() as connection:
    connection.execute(text(f'CREATE DATABASE "{TEMP_DB}"'))
settings.database_url = make_url(REAL_URL).set(database=TEMP_DB).render_as_string(
    hide_password=False)

results = []

# What to put back when the check ends, whether or not it finished.
restore_after = []


def check(name, ok):
    results.append(bool(ok))
    print("PASS" if ok else "FAIL", name)


def run():
    command.upgrade(Config(str(BACKEND / "alembic.ini")), "head")

    from fastapi import HTTPException

    from app.ai import vectors as fake_vectors
    from app.api import deletion, exports
    from app.api.me import PreferencesUpdate, get_me, update_me
    from app.api.projects import ProjectCreate, create_project, list_projects
    from app.db import session
    from app.db.models import DeletionRequest, Project, User
    from app.main import app

    if session.engine.url.database != TEMP_DB:
        raise SystemExit("Stopped: the temporary database is not in use.")

    real_clerk = deletion.delete_clerk_user
    real_files, real_records = deletion.purge_files, deletion.purge_records
    clerk_calls = []

    def fake_clerk(clerk_user_id):
        clerk_calls.append(clerk_user_id)

    def broken(*args, **kwargs):
        raise RuntimeError("simulated failure")

    deletion.delete_clerk_user = fake_clerk
    A, B, C = "test_del_a", "test_del_b", "test_del_c"
    D = "test_del_d"

    # Account deletion clears the user's vectors first. These checks are
    # about the database, so the vector store is stood in for and no real
    # Qdrant is ever contacted, running or not.
    removed_vectors = []

    def record_vectors(user_id):
        """Note the id asked for, and whether the row was still there.

        The row still existing at this moment is what proves the vectors
        are cleared before the user is removed.
        """
        with session.SessionLocal() as probe:
            still_there = probe.scalar(
                select(User.id).where(User.id == uuid.UUID(str(user_id)))
            ) is not None
        removed_vectors.append((str(user_id), still_there))

    def broken_vectors(user_id):
        raise RuntimeError("simulated vector store failure")

    real_delete_user = fake_vectors.delete_user
    fake_vectors.delete_user = record_vectors
    restore_after.append(
        lambda: setattr(fake_vectors, "delete_user", real_delete_user)
    )

    # Their cached summaries go the same way, so no real Redis is needed
    # either, running or not.
    from app.papers import summary_keys as fake_cache

    cleared_summary_keys = []
    real_reachable = fake_cache.reachable
    real_delete_keys = fake_cache.delete_user_keys
    fake_cache.reachable = lambda: True
    fake_cache.delete_user_keys = lambda user_id: cleared_summary_keys.append(
        str(user_id)
    )
    restore_after.append(
        lambda: setattr(fake_cache, "reachable", real_reachable)
    )
    restore_after.append(
        lambda: setattr(fake_cache, "delete_user_keys", real_delete_keys)
    )

    def with_db(function, **kwargs):
        with session.SessionLocal() as db:
            return function(db=db, **kwargs)

    def status_of(error_call):
        try:
            error_call()
        except HTTPException as error:
            return error.status_code
        return None

    def setup(user):
        with_db(get_me, clerk_user_id=user)
        with_db(create_project, payload=ProjectCreate(name=user + " project"),
                clerk_user_id=user)
        made = with_db(exports.create_export, clerk_user_id=user)
        with session.SessionLocal() as db:
            user_id = db.scalar(select(User.id).where(User.clerk_user_id == user))
        return user_id, exports.export_path(user_id, made.id)

    def has_user(user):
        with session.SessionLocal() as db:
            return db.scalar(select(User.id).where(User.clerk_user_id == user)) is not None

    def project_count(user_id):
        with session.SessionLocal() as db:
            return db.scalar(select(func.count()).select_from(Project).where(
                Project.user_id == user_id))

    def delete(user):
        return with_db(deletion.delete_account,
                       payload=deletion.DeleteConfirmation(confirm="DELETE"),
                       clerk_user_id=user).model_dump()

    def read_status(user):
        return with_db(deletion.deletion_status, clerk_user_id=user).model_dump()

    def rejected(**body):
        try:
            deletion.DeleteConfirmation(**body)
        except ValidationError:
            return True
        return False

    def steps(files, records, identity):
        return {"files": files, "records": records, "identity": identity}

    a_id, a_file = setup(A)
    b_id, b_file = setup(B)

    check("wrong word rejected", rejected(confirm="delete") and rejected(confirm="yes"))
    check("extra spaces rejected", rejected(confirm="DELETE "))
    check("empty or missing word rejected", rejected(confirm="") and rejected())
    check("extra fields rejected", rejected(confirm="DELETE", clerk_user_id=B))
    check("no status before deletion",
          status_of(lambda: read_status(A)) == 404 and has_user(A))

    deletion.purge_files = broken
    first = delete(A)
    deletion.purge_files = real_files
    check("file failure is reported", first == {
        "state": "failed", "steps": steps("failed", "pending", "pending")})
    check("nothing later runs after a failure",
          has_user(A) and a_file.exists() and clerk_calls == [])
    save = PreferencesUpdate(academic_role=None, institution=None,
                             research_interests=[], citation_style="IEEE",
                             enabled_sources=[])
    blocked = [
        lambda: with_db(get_me, clerk_user_id=A),
        lambda: with_db(update_me, payload=save, clerk_user_id=A),
        lambda: with_db(list_projects, clerk_user_id=A),
        lambda: with_db(create_project, payload=ProjectCreate(name="x"), clerk_user_id=A),
        lambda: with_db(exports.create_export, clerk_user_id=A),
        lambda: with_db(exports.download_export, export_id=uuid.UUID(a_file.stem),
                        clerk_user_id=A),
    ]
    check("access is blocked at once", [status_of(c) for c in blocked] == [403] * 6)
    check("deletion status stays readable", read_status(A) == first)

    deletion.purge_records = broken
    second = delete(A)
    deletion.purge_records = real_records
    check("database failure is reported", second == {
        "state": "failed", "steps": steps("done", "failed", "pending")})
    check("files removed, records remain",
          not (exports.EXPORT_ROOT / "users" / str(a_id)).exists()
          and has_user(A) and clerk_calls == [])

    deletion.delete_clerk_user = broken
    third = delete(A)
    deletion.delete_clerk_user = fake_clerk
    check("sign-in removal failure is reported", third == {
        "state": "failed", "steps": steps("done", "done", "failed")})
    check("records and projects are gone", not has_user(A) and project_count(a_id) == 0)
    check("the vector store was cleared for this user, before the row went",
          removed_vectors == [(str(a_id), True)])
    check("account cannot be recreated meanwhile",
          status_of(lambda: with_db(get_me, clerk_user_id=A)) == 403 and not has_user(A))

    done = {"state": "complete", "steps": steps("done", "done", "done")}
    check("retry completes", delete(A) == done)
    check("sign-in removed for the right account only", clerk_calls == [A])
    check("repeating is harmless", delete(A) == done and clerk_calls == [A])
    check("complete status is shown", read_status(A) == done)
    check("other user keeps data",
          has_user(B) and project_count(b_id) == 1 and b_file.exists())
    check("other user keeps access",
          len(with_db(list_projects, clerk_user_id=B)) == 1)

    c_id, c_file = setup(C)
    check("normal deletion completes in one go", delete(C) == done
          and not has_user(C) and not c_file.exists() and clerk_calls == [A, C])

    # A vector store that cannot be reached must stop the records step, so
    # vectors are never left behind with no row to find them by.
    d_id, d_file = setup(D)
    fake_vectors.delete_user = broken_vectors
    vector_failure = delete(D)
    fake_vectors.delete_user = record_vectors
    check("a vector store failure fails the records step", vector_failure == {
        "state": "failed", "steps": steps("done", "failed", "pending")})
    check("nothing was removed when the vector store failed",
          has_user(D) and project_count(d_id) == 1)
    check("retrying after the vector store recovers completes",
          delete(D) == done and not has_user(D) and project_count(d_id) == 0)
    check("the retry cleared that user's vectors",
          removed_vectors[-1] == (str(d_id), True))

    with session.SessionLocal() as db:
        db.get(DeletionRequest, A).completed_at = (
            datetime.now(timezone.utc) - timedelta(hours=2))
        db.commit()
    check("finished request is removed after an hour",
          status_of(lambda: read_status(A)) == 404)
    with session.SessionLocal() as db:
        check("its row is gone", db.get(DeletionRequest, A) is None)

    # The real Clerk function, with a fake key and a fake network.
    deletion.delete_clerk_user = real_clerk
    real_key, real_open = settings.clerk_secret_key, urllib.request.urlopen
    sent = []
    reply = {"code": 200}

    class Reply:
        status = 200

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def read(self):
            return b"{}"

    def fake_open(request, *args, **kwargs):
        sent.append(request)
        if reply["code"] != 200:
            raise urllib.error.HTTPError(request.full_url, reply["code"], "x", {}, None)
        return Reply()

    def fails():
        try:
            real_clerk("test_del_x")
        except Exception:
            return True
        return False

    try:
        urllib.request.urlopen = fake_open
        settings.clerk_secret_key = SecretStr("sk_test_fake")
        real_clerk("test_del_x")
        request = sent[-1]
        check("Clerk is asked to delete that user", request.get_method() == "DELETE"
              and request.full_url == "https://api.clerk.com/v1/users/test_del_x"
              and request.get_header("Authorization") == "Bearer sk_test_fake")
        reply["code"] = 404
        check("already deleted in Clerk counts as done", not fails())
        reply["code"] = 500
        check("Clerk error counts as failed", fails())
        settings.clerk_secret_key = SecretStr("")
        before = len(sent)
        check("missing key counts as failed", fails() and len(sent) == before)
    finally:
        urllib.request.urlopen = real_open
        settings.clerk_secret_key = real_key

    paths = app.openapi()["paths"]
    check("delete route exists", "delete" in paths.get("/api/v1/me", {}))
    check("status route exists", "get" in paths.get("/api/v1/me/deletion", {}))


def refused_without_sign_in(method, path, body=None):
    request = urllib.request.Request("http://127.0.0.1:8000" + path, data=body,
                                     method=method,
                                     headers={"Content-Type": "application/json"})
    try:
        urllib.request.urlopen(request, timeout=10)
    except urllib.error.HTTPError as error:
        return error.code == 401
    except urllib.error.URLError:
        print("     (is the backend running?)")
    return False


try:
    with tempfile.TemporaryDirectory() as folder:
        from app.api import exports as export_module

        real_root = export_module.EXPORT_ROOT
        export_module.EXPORT_ROOT = Path(folder)
        try:
            run()
        finally:
            export_module.EXPORT_ROOT = real_root
            # Put the real vector store function back, however this ended.
            for undo in restore_after:
                undo()
            if "app.db.session" in sys.modules:
                sys.modules["app.db.session"].engine.dispose()
finally:
    with admin.connect() as connection:
        connection.execute(text(f'DROP DATABASE IF EXISTS "{TEMP_DB}" WITH (FORCE)'))
    with admin.connect() as connection:
        left = connection.scalar(text(
            "SELECT count(*) FROM pg_database WHERE datname = :n"), {"n": TEMP_DB})
    check("temporary database removed", left == 0)
    admin.dispose()

check("delete without sign-in refused",
      refused_without_sign_in("DELETE", "/api/v1/me", b'{"confirm":"DELETE"}'))
check("status without sign-in refused",
      refused_without_sign_in("GET", "/api/v1/me/deletion"))

print(f"\n{sum(results)} of {len(results)} checks passed")
sys.exit(0 if all(results) else 1)
