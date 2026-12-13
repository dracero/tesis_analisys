"""Microservicio contenedor privado de Crawl4AI + Playwright para Vercel Services."""

from __future__ import annotations

import asyncio
import hmac
import ipaddress
import logging
import os
from typing import List, Optional
from urllib.parse import urlparse

# Asegurar directorio escribible (/tmp) en contenedores serverless antes de importar crawl4ai
os.environ.setdefault("CRAWL4_AI_BASE_DIRECTORY", "/tmp")

from crawl4ai import AsyncWebCrawler, BrowserConfig, CacheMode, CrawlerRunConfig
from fastapi import FastAPI, Header, HTTPException
from pydantic import BaseModel, Field

logger = logging.getLogger(__name__)

app = FastAPI(
    title="Crawl4AI + Playwright Service",
    description="Servicio interno privado para extracción de evidencia web académica con JS rendering.",
    version="1.0.0",
)

_CRAWLER_GLOBAL_SEM: Optional[asyncio.Semaphore] = None


def _get_global_sem() -> asyncio.Semaphore:
    global _CRAWLER_GLOBAL_SEM
    if _CRAWLER_GLOBAL_SEM is None:
        _CRAWLER_GLOBAL_SEM = asyncio.Semaphore(2)
    return _CRAWLER_GLOBAL_SEM


def _is_safe_http_url(raw_url: str) -> bool:
    """Valida que la URL sea http(s) pública y bloquea destinos internos/SSRF básicos."""
    try:
        parsed = urlparse(raw_url.strip())
    except Exception:
        return False

    if parsed.scheme not in ("http", "https"):
        return False

    host = (parsed.hostname or "").strip().lower()
    if not host:
        return False
    if host in ("localhost", "localhost.localdomain") or host.endswith((".local", ".internal")):
        return False

    try:
        ip = ipaddress.ip_address(host)
        if (
            ip.is_private
            or ip.is_loopback
            or ip.is_link_local
            or ip.is_reserved
            or ip.is_multicast
            or ip.is_unspecified
        ):
            return False
    except ValueError:
        # Hostname DNS normal
        pass

    return True


def _verify_auth(authorization: Optional[str]) -> None:
    expected = os.getenv("CRAWL4AI_API_TOKEN", "").strip()
    if not expected:
        return
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Token Bearer requerido.")
    token = authorization[7:].strip()
    if not hmac.compare_digest(token, expected):
        raise HTTPException(status_code=401, detail="Token Bearer inválido.")


class CrawlRequest(BaseModel):
    urls: List[str] = Field(..., min_length=1, max_length=10)
    timeout_ms: int = Field(default=18000, ge=3000, le=30000)
    delay_before_return_html: float = Field(default=1.5, ge=0.0, le=5.0)
    max_chars: int = Field(default=1000, ge=200, le=4000)


class CrawlItemResult(BaseModel):
    url: str
    success: bool
    status_code: Optional[int] = None
    markdown: str = ""
    error: Optional[str] = None


class CrawlResponse(BaseModel):
    results: List[CrawlItemResult]


@app.get("/health")
async def health():
    return {"status": "ok", "service": "crawl4ai-playwright"}


@app.post("/crawl", response_model=CrawlResponse)
async def crawl_urls(
    req: CrawlRequest,
    authorization: Optional[str] = Header(default=None),
):
    _verify_auth(authorization)

    browser_config = BrowserConfig(headless=True, verbose=False, browser_type="chromium")
    run_config = CrawlerRunConfig(
        cache_mode=CacheMode.BYPASS,
        word_count_threshold=15,
        exclude_external_links=True,
        remove_overlay_elements=True,
        delay_before_return_html=req.delay_before_return_html,
        page_timeout=req.timeout_ms,
    )

    per_req_sem = asyncio.Semaphore(3)

    async def _crawl_one(crawler: AsyncWebCrawler, url: str) -> CrawlItemResult:
        if not _is_safe_http_url(url):
            return CrawlItemResult(
                url=url,
                success=False,
                error="URL rechazada por validación de seguridad.",
            )

        async with per_req_sem:
            try:
                res = await crawler.arun(url=url, config=run_config)
                status_code = getattr(res, "status_code", None)
                if status_code is not None and status_code >= 400:
                    return CrawlItemResult(
                        url=url,
                        success=False,
                        status_code=status_code,
                        error=f"HTTP {status_code}",
                    )
                if getattr(res, "success", False):
                    md_obj = getattr(res, "markdown", None)
                    raw_md = (
                        md_obj.raw_markdown
                        if hasattr(md_obj, "raw_markdown")
                        else str(md_obj or "")
                    )
                    clean_md = " ".join(raw_md.split())[: req.max_chars]
                    return CrawlItemResult(
                        url=url,
                        success=bool(clean_md),
                        status_code=status_code,
                        markdown=clean_md,
                    )
                return CrawlItemResult(
                    url=url,
                    success=False,
                    status_code=status_code,
                    error=getattr(res, "error_message", None) or "Crawl sin éxito",
                )
            except Exception as exc:
                logger.warning("Error crawleando %s: %s", url, exc)
                return CrawlItemResult(url=url, success=False, error=str(exc))

    async with _get_global_sem():
        async with AsyncWebCrawler(config=browser_config) as crawler:
            results = await asyncio.gather(*(_crawl_one(crawler, u) for u in req.urls))

    return CrawlResponse(results=list(results))
