// Drives the installed Windows app through WebView2's debugging port (see .github/workflows/windows.yml).
// Runs against the real app data folder, so only run it on a throwaway machine.
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const exe = process.env.APP_EXE;
const shots = 'smoke-screenshots';
mkdirSync(shots, { recursive: true });

const powershell = (script) =>
  execFileSync('powershell', ['-NoProfile', '-Command', script], { encoding: 'utf8', timeout: 60_000 }).trim();

const NATIVE = `Add-Type -Name N -Namespace W -MemberDefinition '
[DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
[DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
[DllImport("user32.dll")] public static extern void mouse_event(uint f, int x, int y, uint d, System.UIntPtr e);
[DllImport("user32.dll")] public static extern bool ShowWindow(System.IntPtr h, int c);
[DllImport("user32.dll")] public static extern bool SetForegroundWindow(System.IntPtr h);';
[W.N]::SetProcessDPIAware() | Out-Null;`;

/** Captures the whole desktop, so the real window is visible and not only the page. */
const desktopShot = (name) => powershell(`${NATIVE}
Add-Type -AssemblyName System.Windows.Forms, System.Drawing;
$b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds;
$i = New-Object System.Drawing.Bitmap $b.Width, $b.Height;
[System.Drawing.Graphics]::FromImage($i).CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size);
$i.Save("$PWD/${shots}/${name}.png")`);

/** Presses, moves and releases the real mouse: drag and drop from the OS is what Tauri can intercept. */
const nativeDrag = (from, to) => powershell(`${NATIVE}
[W.N]::SetCursorPos(${from.x}, ${from.y}) | Out-Null; Start-Sleep -Milliseconds 200;
[W.N]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 200;
for ($i = 1; $i -le 25; $i++) {
  $x = [int](${from.x} + (${to.x} - ${from.x}) * $i / 25); $y = [int](${from.y} + (${to.y} - ${from.y}) * $i / 25);
  [W.N]::SetCursorPos($x, $y) | Out-Null; [W.N]::mouse_event(1, 0, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 30;
}
Start-Sleep -Milliseconds 300; [W.N]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero)`);

/** Gets from the opening screen to the board, creating the account and the board the first time. */
async function openBoard(page) {
  await page.waitForSelector('#gn-username, .gn-spaces-open', { timeout: 30_000 });
  if (await page.locator('#gn-username').isVisible()) {
    await page.fill('#gn-username', 'Smoke');
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByRole('button', { name: /Create your board/ }).click();
    await page.getByRole('button', { name: 'Create without a relay' }).click();
  } else {
    await page.getByRole('button', { name: /Smoke's board/ }).first().click();
  }
  await page.waitForSelector('.canvas-viewport', { timeout: 30_000 });
}

async function launch() {
  const app = spawn(exe, { stdio: 'inherit' });
  let exited = null;
  app.on('exit', (code) => { exited = code; });
  for (let i = 0; i < 60; i++) {
    if (exited !== null) throw new Error(`The app exited with code ${exited}`);
    try {
      const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
      const page = browser.contexts()[0].pages()[0];
      await openBoard(page);
      powershell(`${NATIVE} $h = (Get-Process -Id ${app.pid}).MainWindowHandle; [W.N]::ShowWindow($h, 3); [W.N]::SetForegroundWindow($h)`);
      await sleep(1500);
      return { app, browser, page };
    } catch (e) {
      if (i === 59) throw e;
      await sleep(1000);
    }
  }
}

async function quit({ app, browser }) {
  const gone = new Promise((r) => app.once('exit', r));
  // Closes the window like a user would, so the database shuts down normally.
  powershell(`(Get-Process -Id ${app.pid}).CloseMainWindow() | Out-Null`);
  await gone;
  await browser.close().catch(() => {});
  await sleep(1500);
}

const invoke = (page, cmd, args = {}) =>
  page.evaluate(([c, a]) => window.__TAURI_INTERNALS__.invoke(c, a), [cmd, args]);

/** Every text note in the database, as one string. */
const notes = async (page) => JSON.stringify(await invoke(page, 'get_elements_by_types', { types: ['note'] }));

async function until(what, check) {
  for (let i = 0; i < 40; i++) {
    if (await check()) { console.log(`ok - ${what}`); return; }
    await sleep(250);
  }
  throw new Error(`Timed out: ${what}`);
}

let session;

function fail(e) {
  console.error(e);
  try { desktopShot('failure'); } catch { /* the first error matters more */ }
  session?.app.kill();
  process.exit(1);
}
globalThis.setTimeout(() => fail(new Error('The smoke test took longer than 5 minutes')), 5 * 60_000);

try {
  session = await launch();
  let { page } = session;
  const problems = [];
  page.on('console', (m) => { if (/Content Security Policy|IPC custom protocol failed/i.test(m.text())) problems.push(m.text()); });
  await page.reload();
  await page.waitForSelector('.canvas-viewport');
  await sleep(1500);

  assert.ok((await invoke(page, 'list_boards', { parentId: null })).length > 0);
  console.log('ok - the database opens with cr-sqlite and has a Home board');
  desktopShot('1-home');

  // Where the page sits on the screen, measured from a real mouse move.
  const offset = page.evaluate(() => new Promise((r) =>
    window.addEventListener('mousemove', (e) => r({ x: e.screenX - e.clientX, y: e.screenY - e.clientY, scale: devicePixelRatio }), { once: true })));
  await sleep(500); // powershell() blocks this process, so let the listener reach the page first
  powershell(`${NATIVE} foreach ($x in 400, 420, 440) { [W.N]::SetCursorPos($x, 400) | Out-Null; [W.N]::mouse_event(1, 0, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 150 }`);
  const { x: ox, y: oy, scale } = await offset;
  console.log(`window at ${ox},${oy}, scale ${scale}, page ${await page.evaluate(() => `${innerWidth}x${innerHeight}`)}`);
  const onScreen = (x, y) => ({ x: Math.round((x + ox) * scale), y: Math.round((y + oy) * scale) });

  const count = async () => (await invoke(page, 'get_elements_by_types', { types: ['note'] })).length;
  const before = await count();
  const tool = await page.locator('.milanote-toolbar button[title^="Add Note"]').boundingBox();
  const canvas = await page.locator('.canvas-viewport').boundingBox();
  nativeDrag(
    onScreen(tool.x + tool.width / 2, tool.y + tool.height / 2),
    onScreen(canvas.x + canvas.width * 0.6, canvas.y + canvas.height * 0.75),
  );
  await until('dragging a note from the toolbar with the real mouse adds it', async () => (await count()) === before + 1);
  await sleep(500);
  await page.keyboard.type('Hello from Windows');
  await until('typed text is saved', async () => (await notes(page)).includes('Hello from Windows'));
  await page.keyboard.press('Escape');
  desktopShot('2-note');

  await page.locator('button[title^="Wiki ("]').click();
  await page.waitForSelector('.gn-ws-pin, button[title="New entry"]', { timeout: 10_000 });
  console.log('ok - the wiki sidebar opens');
  desktopShot('3-wiki');
  await page.locator('button[title^="Wiki ("]').click();

  // A selected card replaces the toolbar with its own actions, so click an empty spot first.
  const draw = page.locator('.milanote-toolbar button[title="Draw"]');
  for (const [fx, fy] of [[0.95, 0.5], [0.05, 0.9], [0.5, 0.95], [0.95, 0.15], [0.05, 0.1]]) {
    if (await draw.isVisible()) break;
    await page.mouse.click(canvas.x + canvas.width * fx, canvas.y + canvas.height * fy);
    await sleep(500);
  }
  await draw.click({ timeout: 5000 });
  await page.waitForSelector('[aria-label="Draw on the canvas"]', { timeout: 10_000 });
  console.log('ok - the drawing tool opens');
  desktopShot('4-draw');
  await page.keyboard.press('Escape');

  // The drawing overlay covers the toolbar until it has closed.
  await page.waitForSelector('[aria-label="Draw on the canvas"]', { state: 'detached', timeout: 10_000 });
  const clickEmptySpot = async () => {
    const spot = await page.evaluate(({ x, y, width, height }) => {
      for (let fy = 0.1; fy < 0.95; fy += 0.05) for (let fx = 0.05; fx < 0.95; fx += 0.05) {
        const at = [x + width * fx, y + height * fy];
        const el = document.elementFromPoint(...at);
        if (el?.closest('.canvas-viewport') && !el.closest('.milanote-card, button')) return at;
      }
      return null;
    }, canvas);
    assert.ok(spot, 'no empty spot on the canvas');
    await page.mouse.click(...spot);
  };
  for (const type of ['matrix', 'simulation', 'sweep']) {
    await clickEmptySpot();
    await page.locator('button[title="More Tools"]').click({ timeout: 5000 });
    await page.locator(`.more-tools-item[title^="Add a ${type} "]`).click({ timeout: 5000 });
    await clickEmptySpot(); // places it
    await until(`adding a ${type} card saves it`, async () => (await invoke(page, 'get_elements_by_types', { types: [type] })).length === 1);
    await page.waitForSelector(`.sim-${type}-wrapper`, { timeout: 10_000 });
    await sleep(500);
    desktopShot(`5-${type}`);
  }

  const backup = await invoke(page, 'create_backup', { label: 'smoke' });
  await invoke(page, 'create_board', { title: 'Made after the backup', parentId: null, colorTheme: null }).catch((e) => { throw new Error(`create_board: ${e}`); });
  const boards = async () => JSON.stringify(await invoke(page, 'list_boards', { parentId: null }));
  assert.match(await boards(), /Made after the backup/);
  await invoke(page, 'restore_backup', { filename: backup.filename });
  assert.doesNotMatch(await boards(), /Made after the backup/);
  assert.match(await notes(page), /Hello from Windows/);
  console.log('ok - restoring a backup replaces the live data');

  assert.deepEqual(problems, []);
  console.log('ok - no blocked requests');

  await quit(session);
  session = await launch();
  ({ page } = session);
  assert.match(await notes(page), /Hello from Windows/);
  assert.doesNotMatch(await boards(), /Made after the backup/);
  for (const type of ['matrix', 'simulation', 'sweep']) assert.equal((await invoke(page, 'get_elements_by_types', { types: [type] })).length, 1);
  console.log('ok - data is still there after closing and reopening the app');
  desktopShot('6-reopened');
  await quit(session);
  process.exit(0);
} catch (e) {
  fail(e);
}
