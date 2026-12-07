from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.api.ai import router as ai_router
from app.api.deletion import router as deletion_router
from app.api.exports import router as exports_router
from app.api.filter_presets import router as filter_presets_router
from app.api.jobs import router as jobs_router
from app.api.me import router as me_router
from app.api.projects import router as projects_router
from app.api.saved_papers import router as saved_papers_router
from app.api.search import router as search_router
from app.api.summaries import router as summaries_router
from app.api.summarizer import router as summarizer_router
from app.papers import jobs as job_queue


@asynccontextmanager
async def lifespan(_app: FastAPI):
    """Run the background worker for as long as the app is up.

    Starting it also clears any job left running by an earlier process,
    so nothing is stuck waiting forever.
    """
    job_queue.start_worker()
    try:
        yield
    finally:
        job_queue.stop_worker()


app = FastAPI(title="Scholix API", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:3000"],
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE"],
    allow_headers=["Authorization", "Content-Type"],
)

app.include_router(me_router)
app.include_router(projects_router)
app.include_router(exports_router)
app.include_router(deletion_router)
app.include_router(search_router)
app.include_router(filter_presets_router)
app.include_router(saved_papers_router)
app.include_router(ai_router)
app.include_router(jobs_router)
app.include_router(summaries_router)
app.include_router(summarizer_router)


@app.get("/api/v1/health")
async def health():
    return {"status": "ok"}
