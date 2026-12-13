"""Tests unitarios para el microservicio contenedor Crawl4AI + Playwright."""

import os
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parent))

from fastapi.testclient import TestClient  # noqa: E402
import app as crawler_app  # noqa: E402


class CrawlerServiceTests(unittest.TestCase):
    def setUp(self) -> None:
        self.client = TestClient(crawler_app.app)
        self._orig_token = os.environ.get("CRAWL4AI_API_TOKEN")

    def tearDown(self) -> None:
        if self._orig_token is None:
            os.environ.pop("CRAWL4AI_API_TOKEN", None)
        else:
            os.environ["CRAWL4AI_API_TOKEN"] = self._orig_token

    def test_health(self) -> None:
        resp = self.client.get("/health")
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.json()["status"], "ok")

    def test_ssrf_url_guard(self) -> None:
        self.assertFalse(crawler_app._is_safe_http_url("http://127.0.0.1/secret"))
        self.assertFalse(crawler_app._is_safe_http_url("http://169.254.169.254/latest/meta-data"))
        self.assertFalse(crawler_app._is_safe_http_url("http://localhost:8000/api"))
        self.assertFalse(crawler_app._is_safe_http_url("file:///etc/passwd"))
        self.assertTrue(crawler_app._is_safe_http_url("https://example.org/paper"))

    def test_crawl_requires_token_when_configured_and_returns_markdown(self) -> None:
        os.environ["CRAWL4AI_API_TOKEN"] = "top-secret-token"

        unauth = self.client.post("/crawl", json={"urls": ["https://example.org/paper"]})
        self.assertEqual(unauth.status_code, 401)

        fake_crawler = AsyncMock()
        fake_crawler.__aenter__.return_value = fake_crawler
        fake_crawler.__aexit__.return_value = None
        fake_crawler.arun.return_value = SimpleNamespace(
            success=True,
            status_code=200,
            markdown=SimpleNamespace(raw_markdown="  Abstract   extracted   via   Crawl4AI  "),
        )

        with patch.object(crawler_app, "AsyncWebCrawler", return_value=fake_crawler):
            resp = self.client.post(
                "/crawl",
                json={
                    "urls": ["https://example.org/paper", "http://127.0.0.1/blocked"],
                    "max_chars": 500,
                },
                headers={"Authorization": "Bearer top-secret-token"},
            )

        self.assertEqual(resp.status_code, 200)
        data = resp.json()
        self.assertEqual(len(data["results"]), 2)
        self.assertTrue(data["results"][0]["success"])
        self.assertEqual(data["results"][0]["markdown"], "Abstract extracted via Crawl4AI")
        self.assertFalse(data["results"][1]["success"])
        self.assertIn("seguridad", data["results"][1]["error"])


if __name__ == "__main__":
    unittest.main()
