import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { JSDOM } from 'jsdom';
import ts from 'typescript';

const generated = new URL('../.vite/insights-dom-tests/', import.meta.url);
await mkdir(generated, { recursive: true });
for (const name of ['insights', 'insights-model', 'model', 'preview', 'insights-preview', 'marks', 'windows']) {
  const code = await readFile(new URL(`../src/swarm/${name}.ts`, import.meta.url), 'utf8');
  const result = ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText
    .replace(/import '\.\/insights\.css';/, '')
    .replace(/from '(\.\/[^']+)'/g, "from '$1.mjs'");
  await writeFile(new URL(`${name}.mjs`, generated), result);
}
const { mountInsights } = await import(new URL('insights.mjs', generated));
const { swarmPreview } = await import(new URL('preview.mjs', generated));
const { observatoryPreview } = await import(new URL('insights-preview.mjs', generated));
const { activities } = await import(new URL('model.mjs', generated));
const { flowDiagram } = await import(new URL('marks.mjs', generated));
const { confine } = await import(new URL('windows.mjs', generated));

test('section navigation retains authority fragments and completed operations stay distinct from deliveries', t => {
  const previous = globalThis.document;
  const dom = new JSDOM('<main id="swarm-app"><input id="swarm-find"><footer></footer></main>', { url: 'http://localhost/swarm.html#source=source-1&factory=design-authority-1&kind=source&id=source-1' });
  globalThis.document = dom.window.document;
  t.after(() => { globalThis.document = previous; dom.window.close(); });
  let scrolled = false, selections = 0;
  const view = mountInsights(() => selections++), swarm = swarmPreview();
  view.observe(observatoryPreview(swarm.sources), swarm); view.render(swarm, null);
  document.getElementById('insights-history').scrollIntoView = () => { scrolled = true; };
  const event = new dom.window.MouseEvent('click', { bubbles: true, cancelable: true });
  document.querySelector('a[href="#insights-history"]').dispatchEvent(event);
  assert.equal(event.defaultPrevented, true); assert.equal(scrolled, true); assert.equal(selections, 0);
  assert.match(dom.window.location.hash, /factory=design-authority-1/);
  const tasks = [...document.querySelectorAll('.metric-card')].find(card => card.querySelector('p').textContent === 'Tasks');
  assert.match(tasks.querySelector('small').textContent, /0 delivered · 3 completed/);
});

test('cyclic and disconnected recorded flows keep every node inside the drawing with full identities', t => {
  const previous = globalThis.document, dom = new JSDOM(); globalThis.document = dom.window.document;
  t.after(() => { globalThis.document = previous; dom.window.close(); });
  const nodes = ['a', 'b', 'c', 'unconnected'].map(id => ({ id, label: `Full recorded label for ${id}`, type: 'process' }));
  const flow = { nodes, edges: [{ source: 'a', target: 'b' }, { source: 'b', target: 'c' }, { source: 'c', target: 'a' }] };
  const art = flowDiagram(flow, 'b', 'LAST RECORDED POSITION'), [, , width, height] = art.getAttribute('viewBox').split(' ').map(Number);
  assert.equal(art.querySelectorAll('.flow-art-edge').length, flow.edges.length);
  for (const group of art.querySelectorAll('.flow-art-node')) {
    const [x, y] = group.getAttribute('transform').match(/[\d.]+/g).map(Number), rect = group.querySelector('rect');
    assert.ok(x >= 0 && x + Number(rect.getAttribute('width')) <= width);
    assert.ok(y >= 0 && y + Number(rect.getAttribute('height')) <= height);
    assert.match(group.querySelector('title').textContent, /Full recorded label for/);
  }
  assert.equal(art.querySelectorAll('.flow-art-node').length, nodes.length);
  assert.match(art.querySelector('.is-current title').textContent, /LAST RECORDED POSITION/);
});

test('same-object render expires leased analytics; idle ticks expire worker/provider freshness without rebuilding transcripts', t => {
  const originalDocument = globalThis.document, originalNow = Date.now, base = originalNow(); let now = base;
  const dom = new JSDOM('<main id="swarm-app"><input id="swarm-find"><footer></footer></main>');
  globalThis.document = dom.window.document; Date.now = () => now;
  t.after(() => { globalThis.document = originalDocument; Date.now = originalNow; dom.window.close(); });
  const swarm = swarmPreview(9); swarm.sample = false;
  for (const s of swarm.sources) {
    s.snapshot.observedAt = new Date(base).toISOString();
    for (const c of s.snapshot.snapshot.cells) c.heartbeat = s.snapshot.observedAt;
    for (const task of s.snapshot.snapshot.tasks) if (task.status === 'running') task.leaseExpiry = new Date(base + 1000).toISOString();
  }
  const detail = observatoryPreview(swarm.sources);
  for (const s of detail.sources) {
    for (const w of s.workers) w.observedAt = new Date(base).toISOString();
    for (const m of s.machines) m.observedAt = new Date(base).toISOString();
  }
  const view = mountInsights(() => {}), selection = { sourceId: swarm.sources[0].id, kind: 'source', id: swarm.sources[0].id };
  const metric = label => [...document.querySelectorAll('.metric-card')].find(c => c.querySelector('p').textContent === label);
  view.observe(detail, swarm); view.render(swarm, selection);
  assert.equal(metric('Recent leased cells').querySelector('strong').textContent, '1');
  assert.match(document.querySelector('#insights-workers').textContent, /REPORTED RUNNING HERE/);
  const transcript = document.querySelector('.transcript'), tool = transcript.querySelector('details'), timeline = document.querySelector('.insight-timeline'); tool.open = false; transcript.scrollTop = 23;
  now = base + 2000; view.render(swarm, selection);
  assert.equal(activities(swarm.sources[0], now).get('cell-1'), 'uncertain');
  assert.equal(metric('Recent leased cells').querySelector('strong').textContent, '0');
  now = base + 15001; view.tick();
  assert.match(metric('Sources').querySelector('small').textContent, /1 stale or unavailable/);
  assert.match(document.querySelector('#insights-workers').textContent, /stale observation/);
  assert.match(document.querySelector('#insights-workers').textContent, /LAST RECORDED POSITION/);
  assert.doesNotMatch(document.querySelector('#insights-workers').textContent, /REPORTED RUNNING HERE/);
  assert.match(document.querySelector('#insights-machines').textContent, /STALE PROVIDER OBSERVATION/);
  assert.equal(document.querySelector('.transcript'), transcript);
  assert.equal(document.querySelector('.insight-timeline'), timeline);
  assert.equal(tool.open, false); assert.equal(transcript.scrollTop, 23);
  const metrics = document.querySelector('.metrics-grid'); now++; view.tick();
  assert.equal(document.querySelector('.metrics-grid'), metrics, 'unchanged temporal evidence does not repaint');
});

test('a lens keeps its painted record through close and reopen, and hands focus back to the key that opened it', t => {
  const previous = globalThis.document;
  const dom = new JSDOM('<main id="swarm-app"><input id="swarm-find"><footer></footer></main>', { url: 'http://localhost/swarm.html' });
  globalThis.document = dom.window.document;
  t.after(() => { globalThis.document = previous; dom.window.close(); });
  const view = mountInsights(() => {}), swarm = swarmPreview();
  view.observe(observatoryPreview(swarm.sources), swarm); view.render(swarm, null);
  const key = document.querySelector('a[href="#insights-conversations"]'), lens = document.getElementById('window-conversations');
  document.getElementById('insights-conversations').scrollIntoView = () => {};
  // The opening frame holds the field and the dock: every lens starts closed,
  // inert and invisible — but already painted, and never detached.
  assert.equal(lens.dataset.open, 'false');
  assert.equal(lens.hasAttribute('inert'), true);
  assert.equal(key.getAttribute('aria-expanded'), 'false');
  const transcript = document.querySelector('.transcript'), tool = transcript.querySelector('details');
  assert.ok(lens.contains(transcript));
  tool.open = false; transcript.scrollTop = 41;
  const press = () => key.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
  press();
  assert.equal(lens.dataset.open, 'true');
  assert.equal(lens.hasAttribute('inert'), false);
  assert.equal(key.getAttribute('aria-expanded'), 'true');
  press();
  assert.equal(lens.dataset.open, 'false');
  assert.equal(lens.hasAttribute('inert'), true);
  assert.equal(key.getAttribute('aria-expanded'), 'false');
  assert.equal(document.activeElement, key, 'closing returns focus to the control that opened the lens');
  // Closing hides the lens; it never rebuilds the record it is holding.
  assert.equal(document.querySelector('.transcript'), transcript);
  assert.equal(transcript.scrollTop, 41);
  assert.equal(tool.open, false);
  view.render(swarm, null);
  assert.equal(document.querySelector('.transcript'), transcript);
  assert.equal(tool.open, false);
});

test('a lens that is thrown at the edge keeps its close control on the screen', () => {
  const view = { width: 1280, height: 720 };
  // The rect a drag from (1050,105) to (1240,230) left behind at 1280x720:
  // the frame and the close control in its top-right corner had both crossed
  // the right edge of the viewport.
  const thrown = confine({ left: 1016, top: 197, right: 1436, bottom: 442 }, view, { x: 190, y: 125 });
  const moved = thrown.x - 190;
  assert.ok(moved < 0, 'the window is pulled back from beyond the right edge');
  assert.ok(1436 + moved <= view.width - 10, 'the right edge, where the close control sits, lands inside');
  assert.ok(1016 + moved >= 0, 'pulling it back never pushes the opposite edge out');
  assert.equal(thrown.y, 125, 'a vertical position that was already inside is left alone');
  // A window taller than the viewport overhangs the floor, never the ceiling,
  // so the bar and its close control stay reachable.
  assert.deepEqual(confine({ left: 40, top: -120, right: 500, bottom: 900 }, view, { x: 0, y: -120 }), { x: 0, y: 10 });
  // Wider than the viewport: it overhangs away from the close control.
  assert.deepEqual(confine({ left: -60, top: 60, right: 1340, bottom: 600 }, view, { x: 0, y: 0 }), { x: -70, y: 0 });
  // A window that is already inside is not moved at all.
  assert.deepEqual(confine({ left: 100, top: 100, right: 500, bottom: 400 }, view, { x: 12, y: 8 }), { x: 12, y: 8 });
});
