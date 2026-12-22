# start first:  npx vite --config e2e/vite.config.js --port 5199
import sys
from playwright.sync_api import sync_playwright
errors = []
with sync_playwright() as p:
    pg = p.chromium.launch().new_page(viewport={'width': 1200, 'height': 900})
    pg.on('pageerror', lambda e: errors.append(str(e)))
    pg.goto('http://localhost:5199/'); pg.wait_for_timeout(1500)
    if not pg.locator('input[type=file]').count():
        pg.locator('.btn-primary').first.click()
    pg.locator('input[type=file]').first.set_input_files({'name': 'a.png', 'mimeType': 'image/png', 'buffer': b'x'})
    pg.wait_for_selector('.sym-adv', timeout=30000)
    pg.wait_for_timeout(2500)
    pg.on('console', lambda m: errors.append(m.text) if m.type == 'error' and 'Failed to load resource' not in m.text else None)
    pg.wait_for_timeout(1500)
    def state():                      # main score, feature bars, editor total, editor bars, photo overlay and comparison pixels
        pg.wait_for_timeout(900)
        txt = lambda q: pg.locator(q).first.inner_text() if pg.locator(q).count() else ''
        px = pg.evaluate("() => [...document.querySelectorAll('.sym-report-photo canvas, .sym-results canvas')].map(c => c.toDataURL())")
        return {'feats': txt('.sym-feats'), 'total': txt('.sym-total b'), 'bars': txt('.sym-bars'), 'overlay': px[0], 'views': px[1:]}
    original = state()
    for s_ in pg.locator('.sym-adv > summary').all(): s_.click()
    first = state()
    def main_score(): return pg.locator('body').inner_text()
    assert first['feats'] == original['feats'], 'parity before edits'
    total = first['total'].rstrip('%')
    assert total and total in main_score().split(pg.locator('.sym-feats').inner_text())[0], 'skull score equals editor total ' + total
    assert pg.locator('.sym-regions li').count() == 7
    print('PASS parity before edits, total', total)
    hit = pg.locator('canvas.sym-cv').last
    def xy(x, y):
        hit.scroll_into_view_if_needed(); b_ = hit.bounding_box(); k = min(b_['width'], b_['height']) / 600
        return b_['x'] + (b_['width'] - 600 * k) / 2 + x * k, b_['y'] + (b_['height'] - 600 * k) / 2 + y * k
    def drag(a_, b_):
        pg.mouse.move(*xy(*a_)); p0 = xy(*b_); pg.mouse.down(); pg.mouse.move(*p0, steps=6); pg.mouse.up(); pg.wait_for_timeout(300)
    btn = lambda n: pg.get_by_role('button', name=n, exact=True)
    def check(label, before, keys):
        now = state(); same = [k for k in keys if now[k] == before[k]]
        shown = main_score().split(now['feats'])[0]
        ok = not same and now['total'].rstrip('%') in shown
        print('PASS' if ok else 'FAIL', label, '' if ok else ('unchanged: %s' % same))
        return now
    everything = ['feats', 'total', 'bars', 'overlay', 'views']
    drag((412, 288), (450, 300)); pin = check('pin drag', first, everything)
    print('PASS label shown' if pg.locator('.sym-edited').count() else 'FAIL no edited label')
    # canvas readback differs by antialiasing between redraws, so compare decoded pixels with a small tolerance
    def differ(a_, b_):
        return pg.evaluate("""async ([a, b]) => { const load = (u) => new Promise((r) => { const i = new Image(); i.onload = () => { const c = document.createElement('canvas'); c.width = i.width; c.height = i.height; const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(i, 0, 0); r(g.getImageData(0, 0, c.width, c.height).data); }; i.src = u; });
          const x = await load(a), y = await load(b); if (x.length !== y.length) return 1; let n = 0; for (let i = 0; i < x.length; i += 4) if (Math.abs(x[i] - y[i]) + Math.abs(x[i+1] - y[i+1]) + Math.abs(x[i+2] - y[i+2]) > 30) n++; return n / (x.length / 4); }""", [a_, b_])
    def same(label, ref):
        now = state(); diff = [k for k in ['feats', 'total', 'bars'] if now[k] != ref[k]]
        fr = [differ(a_, b_) for a_, b_ in zip([ref['overlay']] + ref['views'], [now['overlay']] + now['views'])]
        if max(fr) > 0.001: diff.append('pixels %s' % [round(f, 4) for f in fr])
        print('PASS' if not diff else 'FAIL', label, diff or '')
    btn('Undo').click(); same('undo', first)
    btn('Redo').click(); same('redo', pin)
    btn('Reset').click(); same('reset', first)
    box = pg.get_by_label('Nose wings'); box.click(); ex = check('pin exclusion', first, ['total', 'bars', 'feats']); box.click(); same('re-include', first)
    pg.locator('.sym-views button', has_text='Mask').click(); masked = state()
    btn('Eraser').click()
    for y in range(330, 480, 22): drag((410, y), (465, y))
    erased = check('mask erase', masked, ['total', 'overlay'])
    btn('Brush').click()
    for y in range(330, 480, 22): drag((455, y), (505, y))
    check('mask paint', erased, ['total', 'overlay'])
    btn('Reset').click(); same('reset after mask edits', masked)
    pg.screenshot(path='/tmp/en.png', full_page=True)
    pg.set_viewport_size({'width': 390, 'height': 800}); pg.wait_for_timeout(500)
    print('mobile horizontal overflow px:', pg.evaluate('document.documentElement.scrollWidth - innerWidth'))
    pg.locator('[class*=lang] button, button[class*=lang]').first.click(); pg.wait_for_timeout(800)
    print('arabic rendered:', 'الموثوقية' in pg.inner_text('body'), '| untranslated keys:', 'sym.' in pg.inner_text('body'))
    print('arabic mobile overflow px:', pg.evaluate('document.documentElement.scrollWidth - innerWidth'))
    pg.screenshot(path='/tmp/ar.png', full_page=True)
print('page errors:', errors[:3])
