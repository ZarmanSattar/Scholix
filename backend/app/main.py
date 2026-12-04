from fastapi import FastAPI

from app.api.me import router as me_router

app = FastAPI(title="Scholix API")

app.include_router(me_router)


@app.get("/api/v1/health")
async def health():
    return {"status": "ok"}
