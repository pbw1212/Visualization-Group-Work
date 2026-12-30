"""Sample animation-frame intervals in an isolated Edge page. Start server.py first."""

import json
import sys

from playwright.sync_api import expect, sync_playwright


SAMPLE = """async action => {
    const strip = document.querySelector('#strip'), map = document.querySelector('#map');
    const time = document.querySelector('#time');
    const a = strip.getBoundingClientRect(), r = map.getBoundingClientRect();
    const hover = action === 'hover', scrub = action === 'scrub';
    const target = scrub ? strip : map;
    document.querySelector('#tool').value = '2';
    const position = i => ({
        bubbles: true, pointerId: 1,
        clientX: scrub ? a.right - 2 - (i % 15) * (a.width / 15) : r.left + i + 20,
        clientY: scrub ? a.top + 12 : r.top + 20
    });
    const next = () => new Promise(resolve => requestAnimationFrame(() => resolve(performance.now())));
    // Synthetic events have no hardware pointer to capture. The functional tests use a real mouse.
    if (!hover) {
        target.setPointerCapture = () => {};
        target.dispatchEvent(new PointerEvent('pointerdown', position(0)));
    }
    const delays = [];
    let previous = await next();
    for (let i = 0; i < 46; i++) {
        const el = hover ? time.querySelectorAll('[data-day] rect')[i % 15] : target;
        el.dispatchEvent(new PointerEvent(hover ? 'pointerover' : 'pointermove', position(i)));
        const now = await next();
        delays.push(now - previous);
        previous = now;
    }
    if (hover) time.dispatchEvent(new PointerEvent('pointerleave'));
    else {
        target.dispatchEvent(new PointerEvent('pointerup', position(45)));
        delete target.setPointerCapture;
    }
    delays.sort((a, b) => a - b);
    return {
        samples: delays.length, upperMedianMs: +delays[23].toFixed(1),
        p95Ms: +delays[43].toFixed(1), maxMs: +delays[45].toFixed(1),
        over33ms: delays.filter(n => n > 33.4).length
    };
}"""


def measure(browser, base):
    page = browser.new_page(viewport={"width": 1440, "height": 900})
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(base)
    expect(page.locator("#stats")).to_contain_text("2199")
    results = {}
    for index, event in enumerate(("election", "capitol")):
        page.select_option("#event", str(index))
        page.wait_for_timeout(450)
        results[event] = {
            action: page.evaluate(SAMPLE, action) for action in ("scrub", "hover", "pan")
        }
        page.click("#home")
    page.close()
    assert not errors, errors
    return results


if __name__ == "__main__":
    url = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8768/"
    with sync_playwright() as driver:
        edge = driver.chromium.launch(channel="msedge")
        print(json.dumps(measure(edge, url), indent=2))
        edge.close()
