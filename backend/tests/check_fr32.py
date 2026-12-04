"""One-run check for FR-3.2 (profile preferences). Uses temporary test users."""
import sys
import urllib.error
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from pydantic import ValidationError
from sqlalchemy import delete

from app.api.me import PreferencesUpdate, get_me, update_me
from app.db.models import User
from app.db.session import SessionLocal
from app.main import app

A, B = "test_fr32_a", "test_fr32_b"
FOUR = ["semantic_scholar", "openalex", "arxiv", "crossref"]
GOOD = dict(academic_role="Student", institution="COMSATS",
            research_interests=["NLP", "retrieval"], citation_style="IEEE",
            enabled_sources=FOUR)
results = []


def check(name, ok):
    results.append(bool(ok))
    print("PASS" if ok else "FAIL", name)


def rejected(**changes):
    try:
        PreferencesUpdate(**{**GOOD, **changes})
    except ValidationError:
        return True
    return False


def save(user, **changes):
    with SessionLocal() as db:
        update_me(payload=PreferencesUpdate(**{**GOOD, **changes}),
                  clerk_user_id=user, db=db)


def load(user):
    with SessionLocal() as db:
        return get_me(clerk_user_id=user, db=db)


def cleanup():
    with SessionLocal() as db:
        db.execute(delete(User).where(User.clerk_user_id.in_([A, B])))
        db.commit()


cleanup()
try:
    new = load(A)
    check("new profile has defaults", new.academic_role is None
          and new.citation_style == "IEEE" and new.enabled_sources == FOUR)
    load(B)

    save(A, academic_role="  Student  ", citation_style="APA",
         research_interests=[" NLP ", "nlp", "", "retrieval"],
         enabled_sources=["arxiv", "openalex", "arxiv"])
    p = load(A)
    check("values are kept after reload", p.institution == "COMSATS"
          and p.citation_style == "APA")
    check("spaces are trimmed", p.academic_role == "Student")
    check("blank and repeated interests removed",
          p.research_interests == ["NLP", "retrieval"])
    check("source choices saved once", p.enabled_sources == ["arxiv", "openalex"])
    other = load(B)
    check("another user is not changed",
          other.institution is None and other.citation_style == "IEEE")

    save(A, academic_role="   ", institution="", research_interests=[],
         enabled_sources=[])
    p = load(A)
    check("empty fields are allowed", p.academic_role is None
          and p.institution is None and p.research_interests == [])
    check("all sources can be turned off", p.enabled_sources == [])
finally:
    cleanup()

check("unknown citation style rejected", rejected(citation_style="Chicago"))
check("unknown source rejected", rejected(enabled_sources=["google"]))
check("too long role rejected", rejected(academic_role="x" * 101))
check("too long institution rejected", rejected(institution="x" * 201))
check("too many interests rejected",
      rejected(research_interests=[f"i{n}" for n in range(21)]))
check("too long interest rejected", rejected(research_interests=["x" * 81]))
check("user id cannot be sent", rejected(clerk_user_id="someone_else"))
try:
    PreferencesUpdate(citation_style="IEEE")
    check("missing fields rejected", False)
except ValidationError:
    check("missing fields rejected", True)

check("save route exists", "put" in app.openapi()["paths"].get("/api/v1/me", {}))
try:
    request = urllib.request.Request("http://127.0.0.1:8000/api/v1/me", data=b"{}",
                                     method="PUT",
                                     headers={"Content-Type": "application/json"})
    urllib.request.urlopen(request, timeout=10)
    check("save without sign-in refused", False)
except urllib.error.HTTPError as error:
    check("save without sign-in refused", error.code == 401)
except urllib.error.URLError:
    check("save without sign-in refused (is the backend running?)", False)

print(f"\n{sum(results)} of {len(results)} checks passed")
sys.exit(0 if all(results) else 1)
