"""Run against the local server or a served static build with an optional base URL."""
import sys
from urllib.parse import parse_qsl, urlsplit

from playwright.sync_api import expect, sync_playwright


def verify(page, base):
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))

    def query():
        return dict(parse_qsl(urlsplit(page.url).query))

    def ready():
        expect(page.locator("#copy-link")).to_be_enabled(timeout=15000)
        expect(page.locator("#linked-summary")).to_contain_text("条评论")
        expect(page.locator("#status")).not_to_contain_text("失败")

    def switch(panel):
        page.locator(f'[data-panel="{panel}"]').click()
        ready()
        expect(page.locator(f"#{panel}-panel")).to_be_visible()

    page.goto(base)
    page.locator('#flow button[data-flow="2"]').click()
    page.locator('#bars [data-topic="4"]').click()
    expect(page.locator("#stats")).to_contain_text("378 条评论")
    page.locator('[data-page="overview"]').click()
    ready()
    picked = query()["picked"]
    assert len(picked.split(",")) == 30
    for name in ("words", "phase", "replies", "model", "overview"):
        switch(name)
        assert query()["picked"] == picked and query()["flow"] == "3"

    page.locator("#return-desk").click()
    expect(page.locator("#selection")).to_contain_text("已选 30 帖")
    expect(page.locator("#stats")).to_contain_text("378 条评论")

    page.goto(base + "?panel=overview&lo=-3&hi=3")
    ready()
    page.locator(".ledger-row").first.click()
    ready()
    locked = query()["inspect"]
    for name in ("words", "phase", "replies", "model"):
        switch(name)
        assert query()["inspect"] == locked
    page.go_back()
    expect(page.locator("#replies-panel")).to_be_visible()
    page.go_forward()
    expect(page.locator("#model-panel")).to_be_visible()
    page.reload()
    ready()
    page.locator(".weight-row").first.click()
    ready()
    params = query()
    assert params["panel"] == "words" and params["token"]
    assert params["lo"] == "-3" and params["hi"] == "3"
    assert params["inspect"] == locked

    page.goto(base + "?panel=overview&lo=-7&hi=7")
    ready()
    page.locator(".topic-row").first.click(modifiers=["Shift"])
    picked = query()["picked"]
    assert len(picked.split(",")) == 39
    page.locator("#link-only").click()
    ready()
    assert query()["threads"] == picked
    page.locator("#undo").click()
    ready()
    assert query()["picked"] == picked and "threads" not in query()
    page.locator("#link-clear").click()
    assert "picked" not in query()
    page.locator(".topic-name").first.click()
    for panel in ("words", "phase", "replies", "model"):
        page.locator(f'[data-panel="{panel}"]').click()
    ready()
    assert query()["panel"] == "model" and query()["topic"] == "4"
    expect(page.locator("#linked-summary")).to_contain_text("1171 条评论")
    assert not errors, errors


if __name__ == "__main__":
    url = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8768/"
    with sync_playwright() as driver:
        browser = driver.chromium.launch(channel="msedge")
        verify(browser.new_page(viewport={"width": 1440, "height": 900}), url.rstrip("/") + "/")
        browser.close()
        print("Cross-panel selection and navigation checks passed.")

